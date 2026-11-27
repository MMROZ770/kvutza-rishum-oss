// לשונית "התכתבות" בכרטיס התלמיד: כל מה שהוחלף עם התלמיד והוריו במייל, בסמס ובוואטסאפ, ברצף אחד.
// אפשר לצמצם לערוץ אחד או לאדם אחד (התלמיד, האב, האם), למיין, ולכתוב מכאן הודעה: היא מיועדת לתלמיד הזה.
// שליחה לכמה תלמידים נעשית ממסך ההודעות הראשי ("+ תלמידים נוספים" פותח אותו עם התלמיד הזה כבר ברשימה).
import { el, api, load, icon, button, select, textarea, toast, emptyState, skeleton, hebrewDateTime, formatPhone, newKey, loadPref, savePref } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param, href, go } from '../nav.mjs';

const CHANNELS = [['all', 'הכל', 'list'], ['mail', 'מייל', 'mail'], ['sms', 'סמס', 'message'], ['wa', 'וואטסאפ', 'chat']];
const CH_LABEL = { mail: 'מייל', sms: 'סמס', wa: 'וואטסאפ' };

export async function correspondencePanel(student) {
  const host = el('div', { class: 'page' });
  const f = student.family ?? {};
  const emails = [[student.email, 'תלמיד'], [f.fatherEmail, 'אב'], [f.motherEmail, 'אם']].filter(x => x[0]).map(([address, who]) => ({ address: String(address).toLowerCase(), who }));
  const canMail = ctx.can('mail.view'), canSms = ctx.can('sms.inbox'), canSend = ctx.can('messages.send');
  let channel = CHANNELS.some(c => c[0] === param('ch')) ? param('ch') : param('find') ? 'mail' : 'all';
  let who = '';
  let order = loadPref('corrOrder', 'in');
  const state = { mail: null, sms: null, wa: null, accounts: [], mailCanSend: false, errors: {} };

  const listHost = el('div', { class: 'corr-list' }, skeleton(5));
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'ערוץ' });
  const whoChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'עם מי' });
  const orderSel = select([['in', 'נכנסות תחילה'], ['new', 'מהחדש לישן'], ['old', 'מהישן לחדש'], ['channel', 'לפי ערוץ']], { value: order, 'aria-label': 'מיון', onchange: e => { order = e.target.value; savePref('corrOrder', order); draw(); } });
  const mailTools = el('div', {});

  // ===== כתיבה: מיועדת לתלמיד הזה =====
  const targets = () => {
    const sms = (state.sms?.threads ?? []).filter(t => t.canSend).map(t => ({ ch: 'sms', to: t.phone, who: t.who, label: `סמס · ${t.who} · ${formatPhone(t.phone)}`, contactId: t.contactId }));
    const wa = state.wa?.configured ? (state.wa.threads ?? []).map(t => ({ ch: 'wa', to: t.phone, who: t.who, label: `וואטסאפ · ${t.who} · ${formatPhone(t.phone)}${t.listed === 'yes' ? '' : ' · לא רשום עם וואטסאפ'}`, open: t.open, listed: t.listed })) : [];
    const mail = state.mailCanSend ? emails.map(e => ({ ch: 'mail', to: e.address, who: e.who, label: `מייל · ${e.who} · ${e.address}` })) : [];
    return [...sms, ...wa, ...mail];
  };
  const targetSel = select([], { 'aria-label': 'למי ובאיזה ערוץ' });
  const text = textarea({ rows: 2, maxlength: 1500, placeholder: 'כתיבת הודעה לתלמיד או להורים…', 'aria-label': 'הודעה' });
  let key = newKey();
  const sendBtn = button('שליחה', async () => {
    const t = targets()[Number(targetSel.value)];
    if (!t) { toast('אין למי לשלוח: חסר מספר טלפון או מייל בכרטיס', { kind: 'error' }); return; }
    if (t.ch === 'mail') {
      const m = await import('./mail.mjs');
      m.openComposer({ accounts: state.accounts, account: state.accounts[0]?.key, to: [t.to], studentId: student.id, quote: text.value, onSent: () => { text.value = ''; reload('mail'); } });
      return;
    }
    if (!text.value.trim()) { text.focus(); return; }
    try {
      if (t.ch === 'sms') await api('POST', '/api/sms/reply', { phone: t.to, text: text.value, idempotencyKey: key, userId: t.contactId ?? undefined });
      else await api('POST', '/api/wa/send', { phone: t.to, text: text.value, idempotencyKey: key });
      key = newKey(); text.value = ''; toast('ההודעה נשלחה'); reload(t.ch);
    } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
  }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' });
  const composer = el('section', { class: 'card corr-compose', hidden: true }, el('div', { class: 'card-body' },
    el('div', { class: 'toolbar' }, el('strong', {}, `הודעה ל${student.fullName ?? student.name}`), targetSel,
      canSend ? button('תלמידים נוספים', () => go('/sms', { tab: 'send', students: student.id }), { iconName: 'plus', size: 'sm', variant: 'quiet', title: 'שליחה לכמה תלמידים, ממסך ההודעות. התלמיד הזה כבר יהיה ברשימה.' }) : null,
      ctx.can('ai.use') ? button('עזרה בניסוח', () => ctx.openAssistant({ context: { screen: 'כרטיס תלמיד', studentIds: [student.id] }, autoSend: !!text.value.trim(),
        prompt: text.value.trim() ? `שפר את הניסוח של ההודעה הבאה (קצר, מכבד וברור). החזר רק את הנוסח המשופר.\n\n${text.value}` : 'נסח הודעה קצרה ומכבדת לתלמיד או להוריו. שאל אותי קודם מה המטרה אם היא לא ברורה מההתכתבות.' }), { iconName: 'sparkles', size: 'sm', variant: 'quiet' }) : null),
    el('div', { class: 'conv-reply' }, text, sendBtn)));
  function drawComposer() {
    const list = targets();
    composer.hidden = !list.length || !(canSend || state.mailCanSend);
    const keep = list[Number(targetSel.value)]?.label;
    targetSel.replaceChildren(...list.map((t, i) => el('option', { value: i }, t.label)));
    const prefer = list.findIndex(t => (keep ? t.label === keep : channel !== 'all' ? t.ch === channel && t.who === 'תלמיד' : t.who === 'תלמיד'));
    targetSel.value = String(Math.max(0, prefer >= 0 ? prefer : list.findIndex(t => channel === 'all' || t.ch === channel)));
  }

  // ===== הרשימה המאוחדת =====
  function items() {
    const out = [];
    const whoOfMail = t => { const set = new Set((t.participants ?? []).map(p => String(p.email).toLowerCase())); return emails.filter(e => set.has(e.address)).map(e => e.who); };
    for (const [account, threads] of state.mail ?? []) {
      for (const t of threads) out.push({ ch: 'mail', at: t.at, who: whoOfMail(t), incoming: !state.accounts.some(a => a.address.toLowerCase() === String(t.lastFrom?.email ?? '').toLowerCase()),
        title: t.subject, text: t.snippet, count: t.count, unread: t.unread, from: t.lastFrom?.name || t.lastFrom?.email, link: href('/mail', { account: account.key, label: 'ALL', thread: t.id }) });
    }
    for (const chName of ['sms', 'wa']) {
      for (const t of state[chName]?.threads ?? []) for (const m of t.messages) out.push({ ch: chName, at: m.at, who: [t.who], incoming: m.incoming, text: m.text, status: m.status, phone: t.phone, hasMedia: m.hasMedia });
    }
    return out;
  }
  function draw() {
    const all = items();
    const count = c => (c === 'all' ? all.length : all.filter(i => i.ch === c).length);
    const available = CHANNELS.filter(([c]) => c === 'all' || (c === 'mail' ? canMail : c === 'sms' ? canSms : state.wa?.configured));
    chips.replaceChildren(...available.map(([c, label, ic]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(channel === c), onclick: () => { channel = c; setParams({ ch: c === 'all' ? null : c }); draw(); drawComposer(); } },
      icon(ic, { size: 16 }), label, state[c] === null && c !== 'all' ? el('span', { class: 'muted' }, '…') : el('span', { class: 'chip-count' }, String(count(c))))));
    const people = [...new Set(all.flatMap(i => i.who))];
    whoChips.replaceChildren(...(people.length > 1 ? [['', 'כולם'], ...people.map(p => [p, p === 'תלמיד' ? 'התלמיד' : p === 'אב' ? 'האב' : p === 'אם' ? 'האם' : p])].map(([value, label]) =>
      el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(who === value), onclick: () => { who = value; draw(); } }, label)) : []));
    mailTools.hidden = channel !== 'mail';
    const loading = (channel === 'all' ? ['mail', 'sms', 'wa'] : [channel]).some(c => state[c] === null && (c !== 'mail' || canMail) && (c !== 'sms' || canSms));
    let list = all.filter(i => (channel === 'all' || i.ch === channel) && (!who || i.who.includes(who)));
    // "נכנסות תחילה": מה שהתלמיד או ההורים כתבו מופיע בראש, ומה שנשלח מכאן (כולל הודעות לכל הישיבה) מתחתיו
    list.sort((a, b) => (order === 'channel' ? a.ch.localeCompare(b.ch) || String(b.at).localeCompare(String(a.at)) : order === 'old' ? String(a.at).localeCompare(String(b.at))
      : order === 'in' ? (Number(!!b.incoming) - Number(!!a.incoming)) || String(b.at).localeCompare(String(a.at)) : String(b.at).localeCompare(String(a.at))));
    const errors = Object.entries(state.errors).filter(([c]) => channel === 'all' || c === channel).map(([c, message]) => el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), `${CH_LABEL[c]}: ${message}`));
    if (!list.length) {
      listHost.replaceChildren(...errors, loading ? skeleton(4) : emptyState(channel === 'mail' ? 'mail' : 'message', 'אין התכתבות להצגה', channel === 'all' ? 'עדיין לא הוחלפו הודעות עם התלמיד או עם הוריו בערוצים המחוברים.' : null));
      return;
    }
    listHost.replaceChildren(...[...errors, el('ul', { class: 'corr-items' }, list.slice(0, 300).map(i => el('li', { class: `corr-item ${i.incoming ? 'in' : 'out'} ch-${i.ch}` },
      el('div', { class: 'corr-meta' }, el('span', { class: `tag tag-ch tag-${i.ch}` }, icon(i.ch === 'mail' ? 'mail' : i.ch === 'wa' ? 'chat' : 'message', { size: 14 }), CH_LABEL[i.ch]),
        el('span', {}, i.incoming ? `מאת: ${i.ch === 'mail' ? (i.from ?? i.who.join(', ')) : i.who.join(', ')}` : `אל: ${i.who.join(', ') || '—'}`),
        i.phone ? el('span', { class: 'muted ltr', dir: 'ltr' }, formatPhone(i.phone)) : null,
        el('time', { class: 'muted' }, i.at ? hebrewDateTime(i.at) : ''), i.count > 1 ? el('span', { class: 'tag' }, `${i.count} הודעות`) : null, i.unread ? el('span', { class: 'tag tag-hit' }, 'לא נקרא') : null,
        !i.incoming && i.status && i.ch !== 'mail' ? el('span', { class: 'muted' }, ({ delivered: 'נמסר', sent: 'נשלח', read: 'נקרא', failed: 'נכשל' })[i.status] ?? i.status) : null),
      i.title ? el('a', { class: 'corr-title', href: i.link }, i.title) : null,
      el('p', { class: 'corr-text', dir: 'auto' }, i.text || (i.hasMedia ? '(קובץ מצורף)' : '')), i.link ? el('a', { class: 'btn btn-quiet btn-sm', href: i.link }, 'פתיחה במסך המייל') : null))),
      loading ? skeleton(2) : null, list.length > 300 ? el('p', { class: 'muted' }, `מוצגות 300 ההודעות ${order === 'old' ? 'הראשונות' : 'האחרונות'} מתוך ${list.length}.`) : null].filter(Boolean));
  }

  // ===== טעינה: כל ערוץ לחוד, והרשימה מתמלאת כשהוא מגיע =====
  async function reload(only) {
    const want = c => !only || only === c;
    if (want('mail') && canMail) {
      state.mail = null;
      load('/api/mail/accounts').then(async r => {
        state.accounts = r.accounts.filter(a => a.connected); state.mailCanSend = r.canSend && emails.length > 0;
        if (!emails.length || !state.accounts.length) { state.mail = []; return; }
        const lists = await Promise.all(state.accounts.map(async a => [a, (await load(href('/api/mail/threads', { account: a.key, student: student.id }), only ? { fresh: true } : {})).threads]));
        state.mail = lists; delete state.errors.mail;
      }).catch(err => { state.mail = []; state.errors.mail = err.message; }).finally(() => { draw(); drawComposer(); });
    } else if (!canMail) state.mail = [];
    if (want('sms') && canSms) {
      if (only !== 'sms') state.sms = null;
      api('GET', `/api/sms/student?id=${encodeURIComponent(student.id)}`).then(r => { state.sms = r; delete state.errors.sms; if (r.threads.some(t => t.error)) state.errors.sms = 'חלק מהשיחות לא נטענו. נסה לרענן.'; },
        err => { state.sms = { threads: [] }; state.errors.sms = err.message; }).finally(() => { draw(); drawComposer(); });
    } else if (!canSms) state.sms = { threads: [] };
    if (want('wa') && canSms) {
      if (only !== 'wa') state.wa = null;
      api('GET', `/api/wa/student?id=${encodeURIComponent(student.id)}`).then(r => { state.wa = r; delete state.errors.wa; },
        () => { state.wa = { configured: false, threads: [] }; }).finally(() => { draw(); drawComposer(); });
    } else if (!canSms) state.wa = { configured: false, threads: [] };
    draw();
  }

  host.append(...[composer, param('find') ? mailTools : null,
    el('div', { class: 'toolbar' }, chips, whoChips, el('label', { class: 'inline-label', style: { marginInlineStart: 'auto' } }, el('span', {}, 'מיון:'), orderSel),
      button('רענון', () => reload(), { iconName: 'refresh', variant: 'quiet', size: 'sm' })),
    listHost, param('find') ? null : mailTools].filter(Boolean));
  // כלי החיפוש במייל (חיפוש אישור, סיכום עם AI) נשארים זמינים בערוץ "מייל"
  if (canMail) import('./mail.mjs').then(async m => { mailTools.append(el('details', { class: 'card corr-mailtools', open: !!param('find') }, el('summary', {}, 'חיפוש בהתכתבות המייל, וכלי AI'), el('div', { class: 'card-body' }, await m.studentMailPanel(student)))); mailTools.hidden = channel !== 'mail'; }).catch(() => {});
  reload();
  return host;
}
