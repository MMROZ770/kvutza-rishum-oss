// תיבת המייל של ההנהלה בתוך המערכת: שרשורים, קריאה, כתיבה ומענה, ושיוך אוטומטי לתלמידים לפי כתובת.
// כתובות: /mail?account=hanhala&label=INBOX&q=...&thread=<מזהה> · /mail?compose=1&to=a@b.c&student=<מזהה>
// תוכן של מייל מוצג כטקסט בלבד, וקבצים מצורפים רק להורדה: הכל הגיע מבחוץ.
import { el, api, load, peek, warm, markText, icon, button, field, input, select, toast, dialog, confirmDialog, emptyState, skeleton, hebrewDateTime, fileToDataUrl, fileSize, newKey, loadPref, savePref,
  fitViewport, hebrewDatePicker, todayIso, addDays, hebrewDate } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { createApprovalButton } from '../approval-extras.mjs';
import { screen } from './common.mjs';
import { setParams, param, paramList, href, go } from '../nav.mjs';
import { validEmail } from '../phones.mjs';
import { mailSegments, linkTokens, isForward } from '../mail-format.mjs';
import { mailEditor } from '../mail-editor.mjs';
import { htmlToPlain, textToHtml, SUBJECT_MAX } from '../mail-html.mjs';

/**
 * גוף הודעה: מה שהשולח כתב עכשיו, וההיסטוריה המצוטטת מקופלת מתחת ("•••" פותח). ציטוט בתוך ציטוט מוזח פנימה.
 * קישורים נפתחים בלשונית חדשה ומציגים את האתר; כתובת מייל פותחת חלונית כתיבה. הטקסט מגיע נקי מהשרת (src/mail-text.mjs).
 */
export function mailBody(text, { hl = [], subject = '', onEmail = null } = {}) {
  const { main, history } = mailSegments(text, { forward: isForward(subject) });
  const tokens = line => linkTokens(line).map(tok => (tok.t === 'text' ? markText(tok.v, hl)
    : tok.t === 'url' ? el('a', { class: `mail-link${tok.bracketed ? ' mail-link-chip' : ''}`, href: tok.href, target: '_blank', rel: 'noopener noreferrer nofollow', title: tok.href, dir: 'ltr' },
      tok.bracketed ? icon('external', { size: 13 }) : null, tok.label)
    : el('a', { class: 'mail-link', href: `mailto:${tok.v}`, dir: 'ltr', title: onEmail ? `כתיבת מייל אל ${tok.v}` : tok.v,
      onclick: onEmail ? e => { e.preventDefault(); onEmail(tok.v); } : null }, tok.v)));
  // כל פסקה מקבלת כיוון משלה (עברית מימין, כותרות אנגליות של Outlook משמאל), כמו שהשולח ראה אותה
  const paragraphs = lines => lines.reduce((acc, line) => { if (!line.trim()) acc.push([]); else acc.at(-1).push(line); return acc; }, [[]]).filter(p => p.length);
  const tree = items => items.map(it => (it.type === 'quote' ? el('blockquote', { class: 'mail-quote' }, tree(it.children))
    : paragraphs(it.lines).map(p => el('div', { class: 'mail-text', dir: 'auto' }, p.map((line, i) => [i ? '\n' : '', tokens(line)])))));
  const body = el('div', { class: 'mail-body' }, tree(main));
  // מתג: בלי קיפול, ההיסטוריה מוצגת פתוחה מתחת להודעה
  if (history && ctx.feature('mail_fold_quotes') === false) { body.append(el('div', { class: 'mail-history' }, tree(history))); return body; }
  if (history) {
    const flat = JSON.stringify(history);
    const open = hl.length > 0 && markText(flat, hl).length > 1;              // מילת חיפוש בתוך הציטוט: פתוח מההתחלה
    const host = el('div', { class: 'mail-history', hidden: !open }, tree(history));
    const toggle = el('button', { type: 'button', class: 'mail-history-toggle', 'aria-expanded': String(open), title: open ? 'הסתרת ההודעה המצוטטת' : 'הצגת ההודעה המצוטטת',
      onclick: () => { host.hidden = !host.hidden; toggle.setAttribute('aria-expanded', String(!host.hidden)); toggle.title = host.hidden ? 'הצגת ההודעה המצוטטת' : 'הסתרת ההודעה המצוטטת'; label.textContent = host.hidden ? 'ההודעה המצוטטת' : 'הסתרת הציטוט'; } },
      el('span', { class: 'dots', 'aria-hidden': 'true' }, '•••'));
    const label = el('span', {}, open ? 'הסתרת הציטוט' : 'ההודעה המצוטטת');
    toggle.append(label);
    body.append(toggle, host);
  }
  return body;
}

const LABELS = [['INBOX', 'דואר נכנס', 'inbox'], ['UNREAD', 'לא נקראו', 'mail'], ['STARRED', 'חשובים', 'star'], ['SENT', 'נשלחו', 'send'], ['DRAFT', 'טיוטות', 'edit'],
  ['ARCHIVE', 'ארכיון', 'file'], ['ALL', 'כל הדואר', 'list'], ['SPAM', 'ספאם', 'alert'], ['TRASH', 'אשפה', 'trash']];
const who = a => a?.name || a?.email || '';
const draftKey = id => `mailDraft:${id}`;
const narrow = () => matchMedia('(max-width: 900px)').matches;
// כפתור "אחורה" בדפדפן כשהודעה פתוחה: המסך מעדכן את עצמו (סוגר את ההודעה וחוזר לרשימה) בלי לטעון מחדש
let onParams = null;
export function update({ params }) { return onParams ? onParams(params) : false; }

export function render() {
  const st = { account: param('account') ?? loadPref('mailAccount', 'hanhala'), label: param('label') ?? 'INBOX', q: param('q') ?? '', thread: param('thread'), pageToken: null };
  return screen('מייל', async () => {
    const { accounts, canSend } = await load('/api/mail/accounts');
    // הדגשה של מילות חיפוש בתוך השרשור (מגיעים לכאן מ"חיפוש אישור" בכרטיס התלמיד)
    const hl = param('hl') === 'approval' ? APPROVAL_TERMS : (param('hl') ?? '').split(',').filter(Boolean);
    const connected = accounts.filter(a => a.connected);
    if (!connected.length) return el('div', { class: 'page' }, el('div', { class: 'card' }, emptyState('mail', 'תיבות המייל עדיין לא חוברו', 'צריך לחבר את חשבונות ההנהלה בהגדרות השרת.')));
    if (!connected.some(a => a.key === st.account)) st.account = connected[0].key;

    const listHost = el('div', { class: 'mail-list', role: 'list', 'aria-label': 'רשימת ההודעות' });
    // מקלדת: חץ למטה/למעלה עובר בין ההודעות ברשימה (והרשימה נגללת אליהן), Enter פותח
    listHost.addEventListener('keydown', e => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const items = [...listHost.querySelectorAll('.mail-item')];
      const i = items.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const next = items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest' });
    });
    const view = el('section', { class: 'mail-view' });
    const accountSel = select(connected.map(a => [a.key, a.address]), { value: st.account, 'aria-label': 'תיבה', onchange: e => { st.account = e.target.value; savePref('mailAccount', st.account); st.thread = null; loadList(); } });
    const q = input({ type: 'search', value: st.q, placeholder: 'חיפוש במייל…', 'aria-label': 'חיפוש במייל' });
    const folders = el('div', { class: 'mail-folders', role: 'group', 'aria-label': 'תיקייה' });
    let threads = [];
    const syncUrl = () => setParams({ account: st.account, label: st.label === 'INBOX' ? null : st.label, q: st.q, thread: st.thread });

    // ארבע התיקיות הנפוצות כלחצנים, והשאר ב"עוד" (שורה אחת, כדי שהרשימה עצמה תקבל את רוב הגובה)
    const MAIN_FOLDERS = ['INBOX', 'UNREAD', 'STARRED', 'SENT'];
    function drawFolders() {
      const more = LABELS.filter(([key]) => !MAIN_FOLDERS.includes(key));
      const inMore = more.some(([key]) => key === st.label);
      const moreSel = el('select', { class: `input mail-more${inMore ? ' on' : ''}`, 'aria-label': 'תיקיות נוספות',
        onchange: e => { if (!e.target.value) return; st.label = e.target.value; st.thread = null; loadList(); } },
      el('option', { value: '' }, inMore ? 'תיקייה…' : 'עוד…'), more.map(([key, label]) => el('option', { value: key, selected: key === st.label }, label)));
      folders.replaceChildren(...LABELS.filter(([key]) => MAIN_FOLDERS.includes(key)).map(([key, label, ic]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.label === key), title: label,
        onclick: () => { st.label = key; st.thread = null; loadList(); } }, icon(ic, { size: 16 }), el('span', { class: 'chip-label' }, label))), moreSel);
    }
    async function loadList(more = false, fresh = false) {
      drawFolders(); syncUrl();
      if (!more) { st.pageToken = null; threads = []; listHost.replaceChildren(skeleton(6)); }
      try {
        const url = href('/api/mail/threads', { account: st.account, label: st.label, q: st.q, pageToken: st.pageToken });
        // העמוד הראשון מוצג מיד מהעותק השמור ומתעדכן במקום כשהתיבה נענית. "רענון" תמיד פונה לשרת.
        const r = more ? await api('GET', url) : await load(url, { fresh: fresh === true, onFresh: next => { if (!st.pageToken || st.pageToken === next.nextPageToken || threads.length <= next.threads.length) { threads = next.threads; st.pageToken = next.nextPageToken; drawList(); } } });
        threads = more ? [...threads, ...r.threads] : r.threads;
        st.pageToken = r.nextPageToken;
      } catch (err) { listHost.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את התיבה', err.message, button('נסה שוב', () => loadList(), { variant: 'primary' }))); return; }
      drawList();
    }
    function drawList() {
      // ציור מחדש לא מאבד את המיקוד ואת מקום הגלילה (חשוב למקלדת: חץ למטה ממשיך מההודעה שנפתחה)
      const focusedId = listHost.contains(document.activeElement) ? document.activeElement.getAttribute('data-id') : null;
      const top = listHost.scrollTop;
      queueMicrotask(() => { listHost.scrollTop = top; if (focusedId) listHost.querySelector(`.mail-item[data-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true }); });
      if (!threads.length) { listHost.replaceChildren(emptyState('inbox', st.q ? 'אין תוצאות לחיפוש' : 'אין הודעות', null)); return; }
      listHost.replaceChildren(...threads.map(t => el('div', { class: 'mail-row', role: 'listitem' },
        // pointerenter מכסה גם מגע (בלי מאזין touchstart, שמעכב את הגלילה באצבע)
        el('button', { type: 'button', class: `mail-item${t.id === st.thread ? ' active' : ''}${t.unread ? ' unread' : ''}`, 'data-id': t.id, onclick: () => (st.label === 'DRAFT' ? openDraft(t.id) : open(t.id)),
          onpointerenter: () => warm(threadUrl(t.id)) },
          el('span', { class: 'mail-item-top' }, el('strong', {}, who(t.lastFrom), t.count > 1 ? el('span', { class: 'muted' }, ` (${t.count})`) : null), el('time', { class: 'muted' }, hebrewDateTime(t.at))),
          el('span', { class: 'mail-item-subject' }, t.unread ? el('span', { class: 'dot-new', 'aria-label': 'לא נקרא' }) : null, t.subject),
          el('span', { class: 'mail-item-snippet' }, t.snippet),
          t.students.length ? el('span', { class: 'mail-item-tags' }, t.students.slice(0, 3).map(s => el('span', { class: 'tag' }, `${s.name} · ${s.who}`))) : null),
        el('button', { type: 'button', class: `icon-btn mail-star${t.starred ? ' on' : ''}`, 'aria-pressed': String(!!t.starred), 'aria-label': t.starred ? `הסרת הסימון "חשוב": ${t.subject}` : `סימון כחשוב: ${t.subject}`,
          title: t.starred ? 'מסומן כחשוב. לחיצה מסירה את הסימון' : 'סימון כחשוב', onclick: () => star(t) }, icon('star', { size: 18 })),
        ctx.feature('mail_quick') ? el('span', { class: 'mail-quicks' }, moveButtons(t, { small: true })) : null)),
        st.pageToken ? button('הודעות נוספות', () => loadList(true), { variant: 'secondary' }) : '');
    }

    // ===== חשוב (כוכב) =====
    let shown = null;
    async function star(t, on = !t.starred) {
      const item = threads.find(x => x.id === t.id);
      if (item) item.starred = on;
      if (shown?.id === t.id) { shown.starred = on; show(shown); }
      drawList();
      try { await api('POST', '/api/mail/star', { account: st.account, threadId: t.id, starred: on }); }
      catch (err) { if (item) item.starred = !on; if (shown?.id === t.id) { shown.starred = !on; show(shown); } drawList(); toast(err.message, { kind: 'error' }); }
    }

    // ===== ארכיון, מחיקה, שחזור וספאם (הכל נעשה ב־Gmail עצמו) =====
    const MOVE_DONE = { archive: 'הועבר לארכיון', inbox: 'הוחזר לדואר הנכנס', trash: 'הועבר לאשפה', restore: 'שוחזר לדואר הנכנס', spam: 'סומן כספאם', notspam: 'הוחזר לדואר הנכנס' };
    const MOVE_BACK = { archive: 'inbox', trash: 'restore', spam: 'notspam' };
    async function move(t, action) {
      if (action === 'trash' && !(await confirmDialog({ title: 'העברה לאשפה', message: `"${t.subject ?? t.messages?.[0]?.subject ?? ''}" יועבר לאשפה. אפשר לשחזר משם במשך 30 יום, ואחר כך Gmail מוחק אותו סופית.`, confirmLabel: 'לאשפה', danger: true }))) return;
      try { await api('POST', '/api/mail/move', { account: st.account, threadId: t.id, action }); }
      catch (err) { toast(err.message, { kind: 'error' }); return; }
      // השרשור יוצא מהתיקייה שמוצגת עכשיו (חוץ מ"כל הדואר", שבו ארכיון לא משנה כלום)
      const stays = st.label === 'ALL' && (action === 'archive' || action === 'inbox');
      if (!stays) threads = threads.filter(x => x.id !== t.id);
      if (st.thread === t.id && !stays) { st.thread = null; shown = null; syncUrl(); view.replaceChildren(emptyState('mail', 'בחר הודעה מהרשימה', null)); if (wide === 'view') { wide = 'list'; applyLayout(); } }
      drawList();
      const back = MOVE_BACK[action];
      toast(MOVE_DONE[action], back ? { duration: 8000, action: { label: 'ביטול', onClick: async () => { try { await api('POST', '/api/mail/move', { account: st.account, threadId: t.id, action: back }); loadList(false, true); } catch (err) { toast(err.message, { kind: 'error' }); } } } } : {});
    }
    /** כפתורי ההעברה שמתאימים לתיקייה שמוצגת */
    const moveButtons = (t, { small = false } = {}) => {
      const b = (label, action, iconName, variant = 'quiet') => (small
        ? el('button', { type: 'button', class: 'icon-btn mail-quick', 'aria-label': `${label}: ${t.subject ?? ''}`, title: label, onclick: () => move(t, action) }, icon(iconName, { size: 18 }))
        : button(label, () => move(t, action), { variant, size: 'sm', iconName }));
      if (st.label === 'TRASH') return [canSend ? b('שחזור', 'restore', 'undo') : null];
      if (st.label === 'SPAM') return [canSend ? b('לא ספאם', 'notspam', 'inbox') : null];
      if (st.label === 'DRAFT') return [];
      return [st.label === 'ARCHIVE' ? b('לדואר הנכנס', 'inbox', 'inbox') : st.label === 'SENT' ? null : b('ארכיון', 'archive', 'file'),
        canSend ? b('מחיקה', 'trash', 'trash') : null, canSend && !small && st.label !== 'SENT' ? b('ספאם', 'spam', 'alert') : null];
    };

    // ===== טיוטות: נשמרות ב־Gmail. פתיחת טיוטה ממשיכה את הכתיבה מאותה נקודה =====
    async function openDraft(id) {
      st.thread = id; syncUrl(); drawList();
      try {
        const [t, d] = await Promise.all([api('GET', `${threadUrl(id)}&fresh=1`), api('GET', href('/api/mail/drafts', { account: st.account }))]);
        const m = t.messages[t.messages.length - 1];
        const draftId = d.drafts.find(x => x.threadId === id || x.messageId === m.id)?.id ?? null;
        // a draft saved from here comes back with its formatting (html, cleaned on the server); an older one as text
        openComposer({ accounts: connected, account: st.account, to: m.to.map(a => a.email), cc: m.cc.map(a => a.email), subject: m.subject === '(ללא נושא)' ? '' : m.subject,
          html: m.html ?? '', quote: m.html ? '' : (m.text ?? ''), draftId, fresh: true,
          onSent: () => loadList(false, true), onDraft: () => loadList(false, true) });
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }

    // ===== תזכורות ("הזכר לי בהמשך") =====
    const reminderHost = el('div', { class: 'mail-reminders', hidden: true });
    let remind = { reminders: [], canSms: false, canEmail: false };
    async function loadReminders() {
      try { remind = await api('GET', '/api/mail/reminders'); } catch { return; }
      const due = remind.reminders.filter(r => r.due), later = remind.reminders.filter(r => !r.due);
      const row = r => el('li', { class: r.due ? 'due' : '' }, icon('bell', { size: 16 }),
        el('button', { type: 'button', class: 'link-btn', onclick: () => { if (r.account !== st.account) { st.account = r.account; accountSel.value = r.account; loadList(); } open(r.threadId); } }, r.subject || 'שרשור בלי נושא'),
        el('span', { class: 'muted' }, r.due ? 'הגיע הזמן' : hebrewDateTime(r.dueAt)), r.note ? el('span', { class: 'muted' }, `· ${r.note}`) : null,
        button(r.due ? 'טופל' : 'ביטול', async () => {
          if (r.source === 'reminders') await api('POST', r.due ? '/api/reminders/done' : '/api/reminders/cancel', { id: r.id }).catch(() => {});
          else await api('POST', '/api/mail/remind/done', { id: r.id }).catch(() => {});
          loadReminders();
        }, { variant: 'quiet', size: 'sm' }));
      reminderHost.hidden = !remind.reminders.length;
      reminderHost.replaceChildren(...[due.length ? el('ul', { class: 'plain-list' }, due.map(row)) : null,
        later.length ? el('details', {}, el('summary', {}, `תזכורות שנקבעו להמשך (${later.length})`), el('ul', { class: 'plain-list' }, later.map(row))) : null].filter(Boolean));
    }
    // "הזכר לי": חלונית התזכורת האחידה של המערכת (public/reminders.mjs), עם האפשרויות של מייל: מה לצרף מהמייל, והחזרה ל"לא נקראו"
    async function openReminder(t) {
      const subject = t.messages[0].subject;
      const { openReminderDialog } = await import('../reminders.mjs');
      openReminderDialog({ type: 'mail', account: st.account, threadId: t.id, subject, label: subject }, { onSaved: () => loadReminders() });
    }

    // ===== רענון: הרשימה והשרשור הפתוח נטענים מחדש מ־Gmail עצמו (בלי העותקים השמורים) =====
    async function refresh() {
      const openId = st.thread;
      await loadList(false, true);
      if (openId) { st.thread = openId; await open(openId, { fresh: true, keepRead: true }); }
      loadReminders();
      if (threads.length || !st.q) toast(`התיבה עודכנה (${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })})`, { duration: 2500 });
    }

    const threadUrl = id => href('/api/mail/thread', { account: st.account, id });
    async function open(id, { fresh = false, keepRead = false } = {}) {
      const pushed = narrow() && !param('thread');
      st.thread = id;
      if (pushed) pushedHere = true;
      if (pushed) setParams({ account: st.account, label: st.label === 'INBOX' ? null : st.label, q: st.q, thread: id }, { push: true }); else syncUrl();
      layout.classList.add('m-reading');
      // פתיחה מסמנת את השרשור כנקרא: מיד במסך, ובמקביל במערכת וב־Gmail
      const item = threads.find(x => x.id === id);
      if (item && !keepRead) item.unread = false;
      drawList();
      if (!keepRead) api('POST', '/api/mail/read', { account: st.account, threadId: id }).catch(() => {});
      if (wide === 'list') { wide = 'view'; applyLayout(); }
      if (!fresh && !peek(threadUrl(id))) view.replaceChildren(skeleton(8));
      let t;
      try { t = fresh ? await api('GET', `${threadUrl(id)}&fresh=1`) : await load(threadUrl(id), { onFresh: next => { if (st.thread === id) show(next); } }); }
      catch (err) { view.replaceChildren(emptyState('alert', 'לא הצלחנו לפתוח את השרשור', err.message, button('נסה שוב', () => open(id), { variant: 'primary' }))); return; }
      if (st.thread === id) show(t);
    }
    function show(t) {
      shown = t;
      if (t.starred == null) t.starred = !!threads.find(x => x.id === t.id)?.starred;
      const last = t.messages[t.messages.length - 1];
      const myAddress = connected.find(a => a.key === st.account)?.address.toLowerCase();
      const replyTo = all => {
        const target = [...t.messages].reverse().find(m => m.from.email.toLowerCase() !== myAddress) ?? last;
        const others = all ? [...target.to, ...target.cc].map(a => a.email).filter(e => e.toLowerCase() !== myAddress && e !== target.from.email) : [];
        openComposer({ accounts: connected, account: st.account, to: [target.from.email], cc: others, subject: /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`,
          threadId: t.id, inReplyTo: last.messageId, references: last.references, studentId: t.students[0]?.id,
          quote: `\n\n--- ${who(last.from)}, ${hebrewDateTime(last.at)} ---\n${last.text.split('\n').map(l => `> ${l}`).join('\n')}`, onSent: () => open(t.id) });
      };
      const ai = prompt => ctx.openAssistant({ context: { screen: 'מייל', mailThread: { account: st.account, id: t.id }, studentIds: t.students.map(s => s.id) }, prompt, autoSend: true });
      view.replaceChildren(
        el('header', { class: 'mail-head' }, el('h2', {}, t.messages[0].subject),
          el('div', { class: 'row-actions' },
            t.students.map(s => el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(s.id)}/mail`) }, icon('user', { size: 16 }), `${s.name} (${s.who})`)),
            // בטלפון: חזרה לרשימת ההודעות. במחשב, כשההודעה מורחבת על כל הרוחב: החזרת הרשימה לצידה.
            el('span', { class: 'm-only' }, button('חזרה לרשימה', closeThread, { variant: 'secondary', size: 'sm', iconName: 'chevronRight' })),
            wide === 'view' ? el('span', { class: 'd-only' }, button('הצגת הרשימה לצד ההודעה', () => { toggleWide('view'); show(t); }, { variant: 'quiet', size: 'sm', iconName: 'chevronRight' })) : null,
            el('button', { type: 'button', class: 'icon-btn wide-toggle', 'aria-pressed': String(wide === 'view'), 'aria-label': 'הרחבת ההודעה על כל הרוחב', title: 'הרחבת ההודעה על כל הרוחב / חזרה לתצוגה מפוצלת', onclick: () => { toggleWide('view'); show(t); } }, icon('layout')),
            el('button', { type: 'button', class: `icon-btn mail-star${t.starred ? ' on' : ''}`, 'aria-pressed': String(!!t.starred), 'aria-label': t.starred ? 'הסרת הסימון "חשוב"' : 'סימון כחשוב', title: t.starred ? 'מסומן כחשוב. לחיצה מסירה את הסימון' : 'סימון כחשוב', onclick: () => star(t) }, icon('star')),
            button('הזכר לי', () => openReminder(t), { variant: 'quiet', size: 'sm', iconName: 'bell', title: 'הזכר לי בהמשך: ההודעה תחזור לראש הרשימה במועד שתבחר' }),
            moveButtons({ id: t.id, subject: t.messages[0].subject }),
            button('סמן כלא נקרא', async () => {
              try {
                const r = await api('POST', '/api/mail/read', { account: st.account, threadId: t.id, unread: true });
                const item = threads.find(x => x.id === t.id);
                if (item) item.unread = true;
                st.thread = null; shown = null; syncUrl(); drawList();
                view.replaceChildren(emptyState('mail', 'בחר הודעה מהרשימה', null));
                toast(r.gmail === false ? 'סומן כלא נקרא במערכת. ב־Gmail הסימון לא השתנה.' : 'סומן כלא נקרא');
              } catch (err) { toast(err.message, { kind: 'error' }); }
            }, { variant: 'quiet', size: 'sm', iconName: 'mail' }),
            canSend ? button('השב', () => replyTo(false), { variant: 'primary', size: 'sm', iconName: 'reply' }) : null,
            canSend && (last.to.length + last.cc.length > 1) ? button('השב לכולם', () => replyTo(true), { size: 'sm' }) : null,
            // round 10: an approval from the last message we received in the thread (the user checks and saves)
            createApprovalButton(() => { const m = [...t.messages].reverse().find(x => x.from.email.toLowerCase() !== myAddress); return m ? { text: m.text, at: m.at, email: m.from.email, studentIds: t.students.map(s => s.id), channel: 'mail', from: who(m.from) } : null; }),
            ctx.can('ai.use') ? button('סיכום', () => ai('קרא את שרשור המייל הפתוח וסכם אותו: מי כתב, מה ביקש, מה נענה ומה עוד פתוח.'), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null,
            ctx.can('ai.use') && canSend ? button('הצע תשובה', () => ai('קרא את שרשור המייל הפתוח והצע טיוטת תשובה מכבדת ועניינית בשם הנהלת הישיבה. אם חסר מידע כדי לענות, ציין מה חסר.'), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null)),
        el('div', { class: 'mail-messages', tabindex: '0', 'aria-label': 'תוכן השרשור' }, t.messages.map((m, i) => el('details', { class: 'mail-msg', open: i === t.messages.length - 1 || m.unread || (hl.length > 0 && markText(m.text, hl).length > 1) },
          el('summary', {}, el('strong', {}, who(m.from)), el('span', { class: 'muted ltr', dir: 'ltr' }, m.from.name ? ` <${m.from.email}>` : ''), el('time', { class: 'muted' }, hebrewDateTime(m.at))),
          el('p', { class: 'mail-to muted' }, 'אל: ', m.to.map(a => a.email).join(', '), m.cc.length ? ` · עותק: ${m.cc.map(a => a.email).join(', ')}` : ''),
          m.text ? mailBody(m.text, { hl, subject: m.subject, onEmail: canSend ? to => openComposer({ accounts: connected, account: st.account, to: [to], onSent: () => loadList(false, true) }) : null })
            : el('div', { class: 'mail-body' }, el('span', { class: 'muted' }, '(אין תוכן טקסט)')),
          m.attachments.length ? el('div', { class: 'mail-attachments' }, m.attachments.map(a => el('a', { class: 'btn btn-quiet btn-sm', download: a.name,
            href: href('/api/mail/attachment', { account: st.account, message: m.id, id: a.id, name: a.name }) }, icon('paperclip', { size: 16 }), `${a.name} (${fileSize(a.size)})`))) : null))));
    }

    let pushedHere = false;
    function closeThread() {
      if (pushedHere && param('thread')) { pushedHere = false; history.back(); return; }      // נפתחה בטלפון עם כניסה להיסטוריה: אחורה
      st.thread = null; shown = null; syncUrl(); layout.classList.remove('m-reading'); drawList();
      view.replaceChildren(emptyState('mail', 'בחר הודעה מהרשימה', null));
    }
    onParams = params => {
      const want = params?.get?.('thread') ?? null;
      if ((want ?? null) === (st.thread ?? null)) return true;
      if (!want) { st.thread = null; shown = null; layout.classList.remove('m-reading'); drawList(); view.replaceChildren(emptyState('mail', 'בחר הודעה מהרשימה', null)); return true; }
      open(want); return true;
    };

    // חלוקת המסך: גרירת הפס שבין הרשימה להודעה משנה את הרוחב, ואפשר להרחיב את הרשימה או את ההודעה על כל הרוחב. נשמר לכל משתמש.
    const layout = el('div', { class: 'mail-layout' });
    let wide = ['list', 'view'].includes(loadPref('mailWide', '')) ? loadPref('mailWide', '') : '';
    function applyLayout() {
      layout.classList.toggle('wide-list', wide === 'list');
      layout.classList.toggle('wide-view', wide === 'view');
      const w = Number(loadPref('mailListWidth', 0));
      if (w > 0) layout.style.setProperty('--mail-list', `${w}px`); else layout.style.removeProperty('--mail-list');
      for (const b of layout.querySelectorAll('.mail-side .wide-toggle')) b.setAttribute('aria-pressed', String(wide === 'list'));
    }
    function toggleWide(mode) { wide = wide === mode ? '' : mode; savePref('mailWide', wide); applyLayout(); }
    const splitter = el('div', { class: 'mail-splitter', role: 'separator', 'aria-orientation': 'vertical', tabindex: '0',
      'aria-label': 'שינוי רוחב רשימת ההודעות: גרירה, או מקשי החצים', title: 'גרירה לשינוי הרוחב. לחיצה כפולה: חזרה לרוחב הרגיל' });
    const setWidth = (w, save) => {
      const max = Math.max(320, layout.getBoundingClientRect().width - 340);
      const width = Math.round(Math.min(max, Math.max(240, w)));
      layout.style.setProperty('--mail-list', `${width}px`);
      if (save) savePref('mailListWidth', width);
      return width;
    };
    splitter.addEventListener('pointerdown', e => {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      const rect = layout.getBoundingClientRect();
      const rtl = getComputedStyle(layout).direction === 'rtl';
      let width = 0;
      const move = ev => { width = setWidth(rtl ? rect.right - ev.clientX : ev.clientX - rect.left, false); };
      const up = () => { splitter.removeEventListener('pointermove', move); splitter.removeEventListener('pointerup', up); splitter.removeEventListener('pointercancel', up); if (width) savePref('mailListWidth', width); };
      splitter.addEventListener('pointermove', move); splitter.addEventListener('pointerup', up); splitter.addEventListener('pointercancel', up);
    });
    splitter.addEventListener('dblclick', () => { savePref('mailListWidth', 0); applyLayout(); });
    splitter.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const now = layout.querySelector('.mail-side')?.getBoundingClientRect().width ?? 340;
      setWidth(now + (e.key === 'ArrowLeft' ? 32 : -32), true);                 // RTL: שמאלה מרחיב את הרשימה
    });
    // חיבור ישן ל־Gmail (לפני שנוספה הרשאת הסימון): הסימון "נקרא" נשמר במערכת, אבל לא עובר ל־Gmail עד שמחברים מחדש
    const noGmailRead = connected.some(a => a.canMarkRead === false) && ctx.can('settings.manage')
      ? el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('info'), 'הודעה שנפתחת כאן מסומנת כנקראה במערכת. כדי שהסימון יעבור גם ל־Gmail צריך לחבר מחדש את תיבות המייל פעם אחת (ההסבר בניהול ← חיבורים).') : null;

    let timer = null;
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = q.value.trim(); st.thread = null; loadList(); }, 400); });
    // round 15: the tools on top fold away (title, buttons, mailbox, folders), so the list and the message get the height; remembered per user
    const folded = () => loadPref('mailToolsFolded', false) === true;
    const foldBtn = el('button', { type: 'button', class: 'icon-btn mail-fold', 'aria-pressed': String(folded()), title: 'קיפול הכלים שלמעלה / פתיחה', 'aria-label': 'קיפול הכלים שלמעלה',
      onclick: () => { const on = !folded(); savePref('mailToolsFolded', on); page.classList.toggle('mail-folded', on); foldBtn.setAttribute('aria-pressed', String(on)); dispatchEvent(new Event('resize')); } }, icon('chevronDown', { size: 18 }));
    const page = el('div', { class: `page mail-page${folded() ? ' mail-folded' : ''}` },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'מייל'), el('p', { class: 'page-sub' }, 'תיבות ההנהלה. ליד כל שרשור מוצג התלמיד שהכתובת שייכת לו.')),
        el('div', { class: 'page-actions' },
          ctx.can('ai.use') ? button('סיכום הדואר שלא נקרא', () => ctx.openAssistant({ context: { screen: 'מייל' }, autoSend: true,
            prompt: 'עבור על ההודעות שלא נקראו בתיבות המייל של ההנהלה וסכם אותן: לכל הודעה מי שלח, לאיזה תלמיד היא קשורה, מה מבוקש, ומה דחוף. סדר לפי דחיפות.' }), { iconName: 'sparkles' }) : null,
          null)),
      noGmailRead, layout);
    layout.append(
      el('aside', { class: 'card mail-side' }, el('div', { class: 'mail-tools' },
        canSend ? button('הודעה חדשה', () => openComposer({ accounts: connected, account: st.account, onSent: () => loadList(false, true) }), { variant: 'primary', iconName: 'edit', size: 'sm' }) : null,
        button('רענון', refresh, { iconName: 'refresh', variant: 'secondary', size: 'sm', busyLabel: 'מרענן…', title: 'טעינה מחדש של הרשימה ושל ההודעה הפתוחה' }),
        button('כתובות לא אמינות', () => unreliableDialog(canSend), { iconName: 'alert', variant: 'quiet', size: 'sm', title: 'כתובות שמייל אליהן חזר כי התיבה מלאה. לא נשלח אליהן עד ששוחררו.' }),
        el('button', { type: 'button', class: 'icon-btn wide-toggle', 'aria-label': 'הרחבת רשימת ההודעות על כל הרוחב', title: 'הרחבת הרשימה על כל הרוחב / חזרה לתצוגה מפוצלת', onclick: () => toggleWide('list') }, icon('layout')),
        accountSel, el('div', { class: 'search' }, icon('search'), q), foldBtn, folders, reminderHost), listHost),
      splitter,
      el('div', { class: 'card mail-main' }, view));
    applyLayout();
    // שתי החלוניות מקבלות בדיוק את גובה המסך: הרשימה נגללת לעצמה, וההודעה נגללת לעצמה (הכותרת והכפתורים שלה נשארים במקומם)
    fitViewport(layout.querySelector('.mail-side'), { min: 300, exact: true, bottom: 4 });
    fitViewport(layout.querySelector('.mail-main'), { min: 300, exact: true, bottom: 4 });
    view.replaceChildren(emptyState('mail', 'בחר הודעה מהרשימה', null));
    loadReminders();
    await loadList();
    if (st.thread) open(st.thread);
    // קישור ישיר לכתיבת הודעה (למשל לחיצה על כתובת מייל בכרטיס תלמיד)
    if (param('compose') === '1' && canSend && !ctx.refreshing) {
      const to = paramList('to'); const studentId = param('student');
      setParams({ compose: null, to: null, student: null });
      openComposer({ accounts: connected, account: st.account, to, studentId, onSent: () => loadList() });
    }
    return page;
  });
}

/**
 * חלונית כתיבה. הטיוטה נשמרת במכשיר תוך כדי הקלדה, כדי שלא תאבד בסגירה בטעות.
 * מפתח חד־פעמי מונע שליחה כפולה בלחיצה חוזרת או אחרי ניתוק.
 * גוף ההודעה מעוצב (public/mail-editor.mjs): מודגש, נטוי, קו תחתון, רשימות, קישור וגודל גופן, מימין לשמאל.
 * quote: טקסט התחלתי (ציטוט במענה), html: תוכן מעוצב התחלתי (טיוטה ששמורה ב־Gmail).
 */
export function openComposer({ accounts, account, to = [], cc = [], subject = '', threadId, inReplyTo, references, studentId, quote = '', html = '', onSent, draftId = null, fresh = false, onDraft } = {}) {
  const id = threadId ?? 'new';
  let saved = null;
  if (!fresh) { try { saved = JSON.parse(localStorage.getItem(draftKey(id))); } catch { /* אין טיוטה */ } }
  const from = select(accounts.map(a => [a.key, a.address]), { value: saved?.account ?? account, disabled: !!threadId });
  const toBox = input({ type: 'text', dir: 'ltr', value: saved?.to ?? to.join(', '), placeholder: 'name@example.com, ...', autocomplete: 'off' });
  const ccBox = input({ type: 'text', dir: 'ltr', value: saved?.cc ?? cc.join(', '), autocomplete: 'off' });
  const subj = input({ value: saved?.subject ?? subject, maxlength: SUBJECT_MAX });
  // טיוטה במכשיר: html (חדש) או text (טיוטה שנשמרה לפני שהיה עיצוב)
  const editor = mailEditor({ html: saved ? saved.html ?? '' : html, text: saved ? (saved.html ? '' : saved.text ?? '') : quote, required: true, onChange: () => store() });
  const files = el('input', { type: 'file', class: 'input', multiple: true, accept: '.pdf,.jpg,.jpeg,.png,.webp,.txt,.docx,.xlsx' });
  const toField = field('אל', toBox, { required: true, hint: 'כמה כתובות מפרידים בפסיק' });
  const subjField = field('נושא', subj, { required: true });
  subjField.style.gridColumn = '1 / -1';            // שורת הנושא לכל רוחב החלון
  let key = newKey();
  let sent = false;
  const store = () => { if (!sent) { try { localStorage.setItem(draftKey(id), JSON.stringify({ account: from.value, to: toBox.value, cc: ccBox.value, subject: subj.value, html: editor.html() })); } catch { /* מצב פרטי */ } } };
  const parse = v => v.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  // מה שהמשתמש כתב, בלי ההודעה המצוטטת (שורה שמתחילה ב־"--- " ומה שאחריה) - בשביל ה־AI
  const quoteStart = () => [...editor.area.childNodes].findIndex(n => n.textContent.startsWith('--- '));
  const mineText = () => {
    const i = quoteStart();
    if (i < 0) return editor.text().trim();
    const box = document.createElement('div');
    box.append(...[...editor.area.childNodes].slice(0, i).map(n => n.cloneNode(true)));
    return htmlToPlain(box.innerHTML).trim();
  };
  const quoteHtml = () => {
    const i = quoteStart();
    if (i < 0) return '';
    const box = document.createElement('div');
    box.append(...[...editor.area.childNodes].slice(i).map(n => n.cloneNode(true)));
    return box.innerHTML;
  };
  const checkBox = el('div', { class: 'notice notice-info', hidden: true, style: { margin: 0, display: 'block' }, 'aria-live': 'polite' });
  const body = el('div', { style: { display: 'grid', gap: '12px' }, oninput: store },
    saved ? el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('info'), 'שוחזרה טיוטה שלא נשלחה.') : null,
    el('div', { class: 'form-grid' }, field('מאת', from), toField, field('עותק', ccBox), subjField),
    editor.root,
    field('קבצים מצורפים', files, { hint: 'עד 15MB בסך הכל' }),
    ctx.can('ai.use') ? el('div', { class: 'toolbar' },
      button('שיפור ניסוח', async () => {
        const mine = mineText();
        if (!mine) { toast('קודם כותבים את ההודעה, ואז ה־AI משפר את הניסוח', { kind: 'error' }); return; }
        try {
          const r = await api('POST', '/api/ai/draft', { kind: 'mail-improve', prompt: `שפר את הניסוח של המייל הבא: ברור, מכבד ותמציתי, בלי לשנות את התוכן ובלי להוסיף פרטים. החזר רק את הנוסח המשופר של גוף ההודעה.\n\nנושא: ${subj.value}\n\n${mine}` });
          if (!r.text) return;
          const before = editor.html();
          const quoted = quoteHtml();
          editor.setHtml(textToHtml(r.text) + (quoted ? `<div><br></div>${quoted}` : ''));
          store();
          toast('הניסוח שופר.', { duration: 12_000, action: { label: 'החזרת הנוסח שלי', onClick: () => { editor.setHtml(before); store(); } } });
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'quiet', size: 'sm', iconName: 'sparkles', busyLabel: 'משפר…' }),
      button('בדיקה לפני שליחה', async () => {
        const mine = mineText();
        if (!mine) { toast('ההודעה ריקה', { kind: 'error' }); return; }
        try {
          const r = await api('POST', '/api/ai/draft', { kind: 'mail-check', prompt: `בדוק את המייל הבא לפני שליחה: שגיאות כתיב, ניסוח שעלול להתפרש לא נכון, ופרטים חסרים (תאריך, שם, מה מבקשים). ענה ברשימה קצרה של עד חמש נקודות. אם הכל תקין, כתוב "לא מצאתי מה לתקן".\n\nנושא: ${subj.value}\n\n${mine}` });
          checkBox.hidden = false; checkBox.replaceChildren(el('strong', {}, 'בדיקת ה־AI: '), el('div', { style: { whiteSpace: 'pre-wrap', marginTop: '6px' } }, r.text || 'לא התקבלה תשובה'));
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'quiet', size: 'sm', iconName: 'sparkles', busyLabel: 'בודק…' })) : null,
    checkBox);
  const d = dialog({ title: threadId ? 'מענה' : 'הודעה חדשה', size: 'lg', body, actions: [
    button('שליחה', async () => {
      const toList = parse(toBox.value); const ccList = parse(ccBox.value);
      const bad = [...toList, ...ccList].find(a => !validEmail(a));
      toField.setError(!toList.length ? 'צריך לפחות נמען אחד' : bad ? `כתובת לא תקינה: ${bad}` : null);
      subjField.setError(subj.value.trim() ? null : 'חסר נושא');
      if (!toList.length || bad) { toBox.focus(); return; }
      if (!subj.value.trim()) { subj.focus(); return; }
      if (editor.isEmpty()) { toast('ההודעה ריקה', { kind: 'error' }); editor.focus(); return; }
      const list = [...files.files];
      if (list.reduce((n, f) => n + f.size, 0) > 15_000_000) { toast('הקבצים המצורפים גדולים מדי (עד 15MB)', { kind: 'error' }); return; }
      try {
        const attachments = await Promise.all(list.map(async f => ({ name: f.name, dataUrl: await fileToDataUrl(f) })));
        // השרת מנקה את ה־HTML לפי רשימה סגורה ובונה ממנו גם את חלק הטקסט הרגיל
        await api('POST', '/api/mail/send', { account: from.value, to: toList, cc: ccList, subject: subj.value, html: editor.html(), text: editor.text(), threadId, inReplyTo, references, studentId, attachments, idempotencyKey: key });
        sent = true;
        try { localStorage.removeItem(draftKey(id)); } catch { /* מצב פרטי */ }
        if (draftId) api('POST', '/api/mail/draft/delete', { account: from.value, draftId }).catch(() => {});
        d.close(); toast('ההודעה נשלחה'); onSent?.();
      } catch (err) {
        if (err.status !== 409 && err.status !== 502) key = newKey();     // כישלון ודאי לפני השליחה: מותר לנסות שוב עם מפתח חדש
        toast(err.message, { kind: 'error', duration: 10_000 });
      }
    }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' }),
    button('שמירה כטיוטה', async () => {
      try {
        const r = await api('POST', '/api/mail/draft', { account: from.value, to: parse(toBox.value), cc: parse(ccBox.value), subject: subj.value, html: editor.html(), text: editor.text(), threadId, inReplyTo, references, draftId });
        draftId = r.id; sent = true;
        try { localStorage.removeItem(draftKey(id)); } catch { /* מצב פרטי */ }
        d.close(); toast('נשמר בתיקיית הטיוטות'); onDraft?.();
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { iconName: 'file', busyLabel: 'שומר…' }),
    button('מחיקת הטיוטה', async () => {
      if (!editor.isEmpty() && !(await confirmDialog({ title: 'מחיקת הטיוטה', message: 'הטקסט שנכתב יימחק.', confirmLabel: 'מחיקה', danger: true }))) return;
      sent = true; try { localStorage.removeItem(draftKey(id)); } catch { /* מצב פרטי */ }
      if (draftId) { try { await api('POST', '/api/mail/draft/delete', { account: from.value, draftId }); onDraft?.(); } catch { /* נשארת בתיקיית הטיוטות */ } }
      d.close();
    }, { variant: 'quiet' })] });
  if (!toBox.value) toBox.focus();
  else if (!subj.value) subj.focus();
  else editor.focus({ start: !!quote && !saved });    // מענה: הסמן בראש ההודעה, מעל הציטוט
  return d;
}

/** לוח ההתכתבות בכרטיס התלמיד: כל השרשורים עם התלמיד והוריו, משתי התיבות. */
/** מילים שמעידות על אישור (בעברית ובאנגלית). משמשות את "חיפוש אישור הורים במייל". */
export const APPROVAL_TERMS = ['אישור', 'מאשר', 'מאשרת', 'מאשרים', 'מסכים', 'מסכימה', 'מסכימים', 'רשות', 'מרשה', 'מרשים', 'סמארטפון', 'סמרטפון', 'מכשיר חכם', 'אייפון',
  'approve', 'approved', 'approval', 'permission', 'permit', 'consent', 'allow', 'agree', 'smartphone', 'iphone'];

/**
 * ההתכתבות עם התלמיד והוריו, בתוך כרטיס התלמיד. תמיד מוצגים כל השרשורים.
 * כשיש מילות חיפוש: שרשורים שמכילים אותן (גם בגוף ההודעות) מסומנים ועולים לראש הרשימה, והמילים מודגשות בצהוב.
 * שאר השרשורים נשארים מתחת, כי ייתכן שהאישור ניתן במילים אחרות.
 */
export async function studentMailPanel(student) {
  const host = el('div', { class: 'page' });
  let accounts = [], canSend = false, approvalTerms = null;
  try { ({ accounts, canSend, approvalTerms } = await load('/api/mail/accounts')); } catch (err) { host.append(el('div', { class: 'card' }, emptyState('alert', 'תיבת המייל לא זמינה', err.message))); return host; }
  const connected = accounts.filter(a => a.connected);
  const addresses = [student.email, student.family?.fatherEmail, student.family?.motherEmail].filter(Boolean);
  const APPROVAL = approvalTerms?.length ? approvalTerms : APPROVAL_TERMS;
  let terms = param('find') === 'approval' ? [...APPROVAL] : (param('find') ?? '').split(/[,\s]+/).filter(Boolean);
  const search = input({ type: 'search', value: param('find') === 'approval' ? '' : (param('find') ?? ''), placeholder: 'חיפוש בהתכתבות…', 'aria-label': 'חיפוש בהתכתבות עם התלמיד והוריו' });
  const approvalBtn = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(param('find') === 'approval'),
    onclick: () => { const on = approvalBtn.getAttribute('aria-pressed') !== 'true'; approvalBtn.setAttribute('aria-pressed', String(on)); search.value = ''; terms = on ? [...APPROVAL] : []; setParams({ find: on ? 'approval' : null }); draw(); } },
    icon('search', { size: 16 }), 'מילים של אישור');
  let timer = null;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => {
    approvalBtn.setAttribute('aria-pressed', 'false');
    terms = search.value.trim().split(/[,\s]+/).filter(Boolean); setParams({ find: search.value.trim() || null }); draw();
  }, 350); });
  const lists = el('div', { class: 'page' });
  host.append(el('div', { class: 'toolbar' },
    canSend && addresses.length ? button('מייל חדש', () => openComposer({ accounts: connected, account: connected[0]?.key, to: [addresses[0]], studentId: student.id }), { variant: 'primary', iconName: 'edit' }) : null,
    el('div', { class: 'search' }, icon('search'), search), approvalBtn,
    ctx.can('ai.use') ? button('סיכום ההתכתבות', () => ctx.openAssistant({ context: { screen: 'כרטיס תלמיד', studentIds: [student.id] }, autoSend: true,
      prompt: 'סכם את ההתכתבות במייל עם התלמיד והוריו: מה ביקשו, מה נענה, ומה עוד פתוח.' }), { iconName: 'sparkles' }) : null,
    ctx.can('ai.use') ? button('חיפוש אישור עם AI', () => ctx.openAssistant({ context: { screen: 'כרטיס תלמיד', studentIds: [student.id] }, autoSend: true,
      prompt: 'חפש בהתכתבות במייל עם התלמיד והוריו אישור של ההורים (למשל להחזקת מכשיר חכם, לנסיעה או לכל דבר אחר). האישור יכול להיות מנוסח בכל צורה, גם באנגלית וגם בלי המילה "אישור". קרא את השרשורים עצמם. אם מצאת: צטט את המשפט, מי כתב ומתי. אם לא: כתוב זאת במפורש וציין אילו שרשורים בדקת.' }), { iconName: 'sparkles', variant: 'quiet' }) : null),
    lists);
  if (!addresses.length) { lists.append(el('div', { class: 'card' }, emptyState('mail', 'אין כתובות מייל לתלמיד או להוריו', 'אפשר להוסיף כתובת בלשונית "פרטים".'))); return host; }

  const sections = new Map();          // account -> { all: threads[], hits: Set<id>|null, body }
  function draw() {
    for (const [account, sec] of sections) {
      if (!sec.all) continue;
      const query = terms.length ? `{${terms.map(t => (/\s/.test(t) ? `"${t}"` : t)).join(' ')}}` : '';
      sec.hits = null;
      const paint = () => {
        const hit = t => !!sec.hits?.has(t.id) || (terms.length > 0 && markText(`${t.subject} ${t.snippet}`, terms).length > 1);
        const ordered = terms.length ? [...sec.all].sort((x, y) => Number(hit(y)) - Number(hit(x))) : sec.all;
        const found = terms.length ? ordered.filter(hit).length : 0;
        sec.body.replaceChildren(...[
          terms.length ? el('p', { class: 'field-hint', style: { marginTop: 0 } }, sec.hits == null ? 'מחפש גם בתוך ההודעות…'
            : found ? `מילות החיפוש נמצאו ב־${found} שרשורים (מסומנים ומוצגים ראשונים). שאר השרשורים מוצגים מתחת.` : 'מילות החיפוש לא נמצאו. כל השרשורים מוצגים, כי ייתכן שהדבר נכתב במילים אחרות.') : null,
          ordered.length ? el('ul', { class: 'note-list' }, ordered.map(t => el('li', { class: hit(t) ? 'mail-hit' : '' },
            el('div', { class: 'note-meta' }, el('span', {}, hebrewDateTime(t.at)), el('span', {}, who(t.lastFrom)), t.count > 1 ? el('span', { class: 'tag' }, `${t.count} הודעות`) : null,
              hit(t) ? el('span', { class: 'tag tag-hit' }, 'כולל את מילות החיפוש') : null),
            el('a', { href: href('/mail', { account: account.key, label: 'ALL', thread: t.id, hl: terms.length ? (param('find') === 'approval' ? 'approval' : terms.join(',')) : null }) }, el('strong', {}, markText(t.subject, terms))),
            el('p', { class: 'muted' }, markText(t.snippet, terms))))) : el('p', { class: 'muted' }, 'אין התכתבות בתיבה הזו.')].filter(Boolean));
      };
      paint();
      if (query) {
        const mine = terms.join('|');
        api('GET', href('/api/mail/threads', { account: account.key, student: student.id, q: query })).then(r => {
          if (mine !== terms.join('|')) return;                 // החיפוש השתנה בינתיים
          sec.hits = new Set(r.threads.map(t => t.id)); paint();
        }, () => { sec.hits = new Set(); paint(); });
      }
    }
  }
  for (const account of connected) {
    const body = el('div', { class: 'card-body' }, skeleton(3));
    lists.append(el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, account.address)), body));
    const sec = { all: null, hits: null, body };
    sections.set(account, sec);
    const url = href('/api/mail/threads', { account: account.key, student: student.id });
    load(url, { onFresh: r => { sec.all = r.threads; draw(); } }).then(r => { sec.all = r.threads; draw(); },
      err => { body.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון', err.message)); });
  }
  return host;
}

/**
 * round 13: addresses marked unreliable (a mail to them bounced because the mailbox was full). No mail goes to them until released here;
 * the mark belongs to the address, so it holds even when the address is deleted from a card and typed again.
 */
async function unreliableDialog(canSend) {
  const host = el('div', {}, skeleton(3));
  const d = dialog({ title: 'כתובות לא אמינות', size: 'lg', body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'מייל שחזר כי תיבת הנמען מלאה מסמן את הכתובת, והמערכת לא שולחת אליה שוב (גם בהודעות לרבים), גם אם הכתובת נמחקת ומוזנת מחדש. כשהנמען פינה את התיבה, משחררים כאן.'),
    host), actions: [
      button('בדיקה עכשיו', async () => { try { const r = await api('POST', '/api/mail/unreliable/scan', {}); toast(r.marked?.length ? `סומנו ${r.marked.length} כתובות` : 'לא נמצאו החזרות חדשות'); draw(); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'secondary', iconName: 'refresh' }),
      button('סגירה', () => d.close(), { variant: 'primary' })] });
  async function draw() {
    let r;
    try { r = await api('GET', '/api/mail/unreliable'); } catch (err) { host.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון', err.message)); return; }
    if (!r.addresses.length) { host.replaceChildren(emptyState('checkCircle', 'אין כתובות לא אמינות', 'כשמייל יחזור כי התיבה מלאה, הכתובת תופיע כאן.')); return; }
    host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['כתובת', 'סיבה', 'פעמים', 'לאחרונה', ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, r.addresses.map(a => el('tr', { class: a.released ? 'row-muted' : '' },
        el('th', { scope: 'row', dir: 'ltr', style: { textAlign: 'right' } }, a.address),
        el('td', {}, a.reason === 'manual' ? 'סומנה ידנית' : 'התיבה מלאה', a.detail ? el('div', { class: 'muted', dir: 'ltr', style: { fontSize: '.8rem' } }, a.detail) : null),
        el('td', { class: 'num' }, String(a.count)), el('td', {}, hebrewDateTime(a.lastAt)),
        el('td', {}, a.released ? el('span', { class: 'muted' }, 'שוחררה') : canSend ? button('שחרור', async () => {
          if (!(await confirmDialog({ title: 'שחרור הכתובת', message: `מותר יהיה לשלוח שוב אל ${a.address}. אם המייל יחזור שוב, הכתובת תסומן שוב.`, confirmLabel: 'שחרור' }))) return;
          try { await api('POST', '/api/mail/unreliable', { address: a.address, release: true }); toast('הכתובת שוחררה'); draw(); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { size: 'sm', variant: 'quiet' }) : null)))))));
  }
  draw();
}

