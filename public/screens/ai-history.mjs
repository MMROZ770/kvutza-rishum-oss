// השיחות עם עוזר ה־AI: כל משתמש רואה את השיחות שלו, קורא אותן וממשיך אותן. מנהל ואדמין רואים את של כולם (לקריאה) ומסננים לפי משתמש.
// כתובת: /ai-history?user=<מזהה|all>&q=<חיפוש>&hidden=1&conv=<מזהה שיחה פתוחה>
// השרת: src/ai-history.mjs. תקופת השמירה (למי שמנהל הגדרות) נקבעת כאן, ושיחות ישנות ממנה נמחקות לצמיתות.
import { el, api, load, icon, button, input, select, toast, dialog, confirmDialog, emptyState, richText, hebrewDateTime, pageHeader } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { param, setParams } from '../nav.mjs';

const RETENTION = [[30, 'חודש'], [90, 'שלושה חודשים'], [180, 'חצי שנה'], [365, 'שנה'], [730, 'שנתיים'], [0, 'לשמור תמיד']];
const retentionText = days => RETENTION.find(r => r[0] === days)?.[1] ?? `${days} יום`;
const money = v => (v == null ? '' : `$${v < 0.01 && v > 0 ? v.toFixed(3) : v.toFixed(2)}`);
const MODE = { fast: 'מהיר', deep: 'מעמיק', auto: 'רגיל' };

/** replaceChildren that skips null and false (replaceChildren itself would print them as text) */
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

export function render() {
  return screen('השיחות עם ה־AI', async () => {
    if (!ctx.can('ai.use') && !ctx.can('ai.history_all')) return el('div', { class: 'page' }, emptyState('lock', 'אין לך גישה לעוזר ה־AI', null));
    if (!ctx.feature('ai_history')) return el('div', { class: 'page' }, pageHeader('השיחות עם ה־AI'), el('div', { class: 'card' }, emptyState('history', 'מסך ההיסטוריה כבוי', 'אפשר להפעיל אותו בהגדרות (יכולות: "היסטוריית השיחות עם ה־AI"). השיחות האחרונות זמינות גם בחלונית העוזר.')));
    const st = { user: param('user') ?? '', q: param('q') ?? '', hidden: param('hidden') === '1' };
    const query = (extra = {}) => { const u = new URLSearchParams(); if (st.user) u.set('user', st.user); if (st.q) u.set('q', st.q); if (st.hidden) u.set('hidden', '1'); for (const [k, v] of Object.entries(extra)) if (v) u.set(k, v); return `/api/ai/history${u.size ? `?${u}` : ''}`; };
    let data = await load(query());
    const listHost = el('div', { class: 'aih-list', 'aria-live': 'polite' });
    const more = el('div', { class: 'aih-more' });
    const totalEl = el('span', { class: 'muted aih-total' });

    const row = c => el('button', { type: 'button', class: `aih-row${c.hidden ? ' is-hidden' : ''}`, 'data-id': c.id, onclick: () => openConversation(c.id) },
      el('span', { class: 'aih-q' }, c.firstQuestion || c.title || 'שיחה'),
      el('span', { class: 'aih-meta' },
        el('span', {}, icon('clock', { size: 14 }), hebrewDateTime(c.updatedAt)),
        data.canAll && c.userName ? el('span', {}, icon('user', { size: 14 }), c.userName) : null,
        el('span', {}, `${c.answers} ${c.answers === 1 ? 'תשובה' : 'תשובות'}`),
        data.showCost && c.cost != null ? el('span', { class: 'aih-cost', title: 'הערכה לפי מספר הטוקנים' }, money(c.cost)) : null,
        c.hidden ? el('span', { class: 'tag' }, 'הוסתרה על ידי המשתמש') : null));
    function drawList(append = false, page = data) {
      if (!append) listHost.replaceChildren();
      if (!append && !page.conversations.length) listHost.append(emptyState('history', st.q ? 'אין שיחות שמתאימות לחיפוש' : 'עוד אין שיחות', st.q ? 'נסו מילה אחרת.' : 'שיחה עם העוזר נשמרת כאן לבד. פותחים את העוזר בכפתור ה־AI למעלה.'));
      listHost.append(...page.conversations.map(row));
      put(more, page.next ? button('עוד שיחות', async () => {
        try { const next = await api('GET', query({ before: page.next })); data.conversations.push(...next.conversations); drawList(true, next); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'quiet', iconName: 'chevronDown', busyLabel: 'טוען…' }) : null);
      totalEl.textContent = data.showCost && data.total != null ? `החודש${st.user && st.user !== 'all' ? ' (המשתמש שנבחר)' : ''}: כ־${money(data.total)}` : '';
    }
    async function reload() {
      setParams({ user: st.user || null, q: st.q || null, hidden: st.hidden ? 1 : null });
      try { data = await api('GET', query()); drawList(); } catch (err) { listHost.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את השיחות', err.message)); }
    }

    // ----- סרגל: חיפוש, משתמש, שיחות מוסתרות, תקופת שמירה -----
    let timer = null;
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: st.q, placeholder: 'חיפוש בשאלות…', 'aria-label': 'חיפוש בשאלה הראשונה של השיחה',
      oninput: e => { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value.trim(); reload(); }, 250); } }));
    const userSel = data.canAll ? select([['', 'כל המשתמשים'], [ctx.me.id, 'השיחות שלי'], ...data.users.filter(u => u.id !== ctx.me.id).map(u => [u.id, u.name])], { value: st.user, 'aria-label': 'של מי השיחות',
      onchange: e => { st.user = e.target.value; reload(); } }) : null;
    const hiddenBtn = data.canAll ? el('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.hidden), title: 'שיחות שהמשתמש מחק מהרשימה שלו. הן נמחקות לגמרי בסוף תקופת השמירה.',
      onclick: () => { st.hidden = !st.hidden; hiddenBtn.setAttribute('aria-pressed', String(st.hidden)); reload(); } }, 'גם מה שהוסתר') : null;
    const keep = el('span', { class: 'muted aih-keep' }, icon('lock', { size: 14 }), ` נשמרות: ${retentionText(data.retentionDays)}`);
    const keepBtn = data.canManage ? button('תקופת שמירה', () => openRetention(), { variant: 'quiet', size: 'sm', iconName: 'settings' }) : null;

    async function openRetention() {
      const sel = select(RETENTION.map(([d, t]) => [String(d), t]), { value: String(data.retentionDays), 'aria-label': 'כמה זמן לשמור את השיחות' });
      const warn = el('p', { class: 'field-hint', 'aria-live': 'polite', style: { margin: 0 } });
      const check = async () => {
        warn.textContent = '';
        try { const r = await api('POST', '/api/ai/history/settings', { retentionDays: Number(sel.value), dryRun: true }); warn.textContent = r.wouldDelete ? `${r.wouldDelete} שיחות ישנות יותר יימחקו לצמיתות מיד עם השמירה.` : 'אף שיחה לא תימחק עכשיו.'; }
        catch (err) { warn.textContent = err.message; }
      };
      sel.addEventListener('change', check);
      const d = dialog({ title: 'תקופת השמירה של שיחות ה־AI', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
        el('p', { class: 'muted', style: { margin: 0 } }, 'שיחה שלא נגעו בה יותר מהתקופה הזו נמחקת לצמיתות (השאלות, התשובות וההצעות לפעולה). המחיקה רצה פעם ביום. היומן של המערכת שומר רק שנשאלה שאלה, בלי התוכן.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'לשמור'), sel), warn),
      actions: [button('שמירה', async () => {
        const days = Number(sel.value);
        try {
          const dry = await api('POST', '/api/ai/history/settings', { retentionDays: days, dryRun: true });
          if (dry.wouldDelete && !(await confirmDialog({ title: 'מחיקה לצמיתות', message: `${dry.wouldDelete} שיחות ישנות מ${retentionText(days)} יימחקו עכשיו, ואי אפשר יהיה לשחזר אותן. להמשיך?`, confirmLabel: 'שמירה ומחיקה', danger: true }))) return;
          const r = await api('POST', '/api/ai/history/settings', { retentionDays: days });
          data.retentionDays = days; keep.lastChild.textContent = ` נשמרות: ${retentionText(days)}`;
          d.close(); toast(r.deleted ? `נשמר. ${r.deleted} שיחות ישנות נמחקו.` : 'נשמר');
          if (r.deleted) reload();
        } catch (err) { warn.textContent = err.message; }
      }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
      check();
    }

    // ----- קריאת שיחה -----
    async function openConversation(id) {
      setParams({ conv: id });
      const host = el('div', { class: 'aih-read' }, el('p', { class: 'muted' }, 'טוען…'));
      const foot = el('div', { class: 'aih-read-foot' });
      const d = dialog({ title: 'שיחה עם העוזר', size: 'lg', body: el('div', { style: { display: 'grid', gap: '10px' } }, host, foot), onClose: () => setParams({ conv: null }), actions: [] });
      try {
        const c = await api('GET', `/api/ai/history/conversation?id=${encodeURIComponent(id)}`);
        const head = el('div', { class: 'aih-read-head' },
          el('span', {}, icon('clock', { size: 14 }), hebrewDateTime(c.createdAt)),
          !c.mine && c.user?.name ? el('span', {}, icon('user', { size: 14 }), c.user.name) : null,
          c.context?.screen ? el('span', {}, `נפתחה מ: ${c.context.screen}`) : null,
          c.cost != null ? el('span', { class: 'aih-cost' }, `סה״כ כ־${money(c.cost)}`) : null,
          c.hidden ? el('span', { class: 'tag' }, 'הוסתרה על ידי המשתמש') : null,
          !c.mine ? el('span', { class: 'tag' }, 'לקריאה בלבד') : null);
        put(host, head, ...c.messages.map(m => (m.role === 'user'
          ? el('div', { class: 'ai-msg ai-user' }, el('p', {}, m.text))
          : el('div', { class: 'ai-msg ai-bot' }, richText(m.text.replace(/\[\[action:\d+\]\]/g, '').replace(/\n?\s*המשך:\s*[^\n]+\s*$/, '')),
            el('div', { class: 'ai-answer-foot' }, el('span', { class: 'ai-meta' }, [hebrewDateTime(m.at), MODE[m.mode] ?? null, m.cost != null ? `כ־${money(m.cost)}` : null].filter(Boolean).join(' · ')))))),
        c.actions.length ? el('p', { class: 'muted', style: { margin: 0 } }, `הצעות לפעולה בשיחה: ${c.actions.map(a => ({ done: 'בוצעה', declined: 'נדחתה', failed: 'נכשלה', pending: 'ממתינה', running: 'בביצוע' }[a.status] ?? a.status)).join(', ')}`) : null);
        put(foot, 
          c.canContinue ? button('המשך השיחה', async () => { d.close(); await ctx.openAssistant({ conversationId: c.id }); }, { variant: 'primary', iconName: 'chat' }) : null,
          c.mine && !c.hidden ? button('מחיקה', async () => {
            if (!(await confirmDialog({ title: 'מחיקת השיחה', message: data.canAll ? 'השיחה תימחק מהרשימה.' : 'השיחה תיעלם מהרשימה שלך. ההנהלה יכולה עוד לראות אותה עד שתימחק לגמרי בסוף תקופת השמירה.', confirmLabel: 'מחיקה', danger: true }))) return;
            try { await api('POST', '/api/ai/conversation/delete', { id: c.id }); d.close(); toast('השיחה נמחקה מהרשימה'); reload(); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', iconName: 'trash' }) : null,
          button('סגירה', () => d.close(), { variant: 'quiet' }));
      } catch (err) { host.replaceChildren(emptyState('alert', 'לא הצלחנו לפתוח את השיחה', err.message)); foot.replaceChildren(button('סגירה', () => d.close(), { variant: 'quiet' })); }
    }

    drawList();
    const page = el('div', { class: 'page aih-page' },
      pageHeader('השיחות עם ה־AI', { subtitle: data.canAll ? 'השיחות של כל המשתמשים עם עוזר ה־AI. השיחות של אחרים פתוחות לקריאה בלבד.' : 'השיחות שלך עם עוזר ה־AI: קריאה, חיפוש והמשך של שיחה קודמת.',
        actions: ctx.can('ai.use') ? [button('שיחה חדשה', () => ctx.openAssistant({}), { variant: 'primary', iconName: 'sparkles' })] : [] }),
      el('div', { class: 'toolbar aih-tools' }, search, userSel, hiddenBtn, el('span', { class: 'aih-keep-wrap' }, keep, keepBtn), totalEl),
      el('div', { class: 'card' }, el('div', { class: 'card-body aih-body' }, listHost, more)));
    const open = param('conv');
    if (open && !ctx.refreshing) setTimeout(() => openConversation(open), 0);
    return page;
  });
}
