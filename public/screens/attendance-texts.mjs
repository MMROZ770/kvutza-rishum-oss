// לשונית "רשימות בהודעה" במסך הרושמים: כל רשימת נוכחים שנשלחה בסמס או בוואטסאפ (או דרך העוזר והחיבורים),
// מה נרשם, מה לא זוהה, והתיקונים שנשלחו אחריה. כאן גם אפשר להדביק רשימה (תצוגה מקדימה ואז רישום),
// האדמין קובע את ההגדרות, ובהדגמה אפשר לשלוח הודעה נכנסת מדומה.
import { el, api, load, icon, button, field, input, textarea, select, dialog, toast, emptyState, hebrewDatePicker, hebrewDateTime, todayIso, addDays } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go, param } from '../nav.mjs';

const KIND = { list: 'רשימה', add: 'הוספה', remove: 'הסרה', cancel: 'ביטול' };
const STATUS_WORD = { present: 'נוכח', late: 'איחור', absent: 'חסר', clear: 'בלי רישום', cleared: 'בלי רישום' };
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function textsTab(body) {
  const to = ISO.test(param('to') ?? '') ? param('to') : todayIso();
  const from = ISO.test(param('from') ?? '') ? param('from') : addDays(to, -6);
  const data = await load(`/api/attendance/texts?from=${from}&to=${to}`);
  const nav = changes => go('/registrars', { tab: 'texts', from, to, ...changes });
  const fromPick = hebrewDatePicker({ label: 'מתאריך', value: from, onChange: v => nav({ from: v }) });
  const toPick = hebrewDatePicker({ label: 'עד תאריך', value: to, onChange: v => nav({ to: v }) });
  const parents = data.texts.filter(t => !t.parentId);
  const children = new Map();
  for (const t of data.texts) if (t.parentId) { if (!children.has(t.parentId)) children.set(t.parentId, []); children.get(t.parentId).unshift(t); }
  const names = list => list.map(m => m.name).join(', ');
  const block = (label, value, cls = '') => (value ? el('p', { class: `at-line ${cls}` }, el('strong', {}, `${label}: `), value) : null);
  const entry = (t, nested = false) => el('li', { class: `at-item${nested ? ' at-nested' : ''}${t.status === 'cancelled' ? ' at-cancelled' : ''}` },
    el('div', { class: 'at-head' },
      el('span', { class: 'tag' }, t.channelLabel), nested ? el('span', { class: 'tag' }, KIND[t.kind]) : null,
      el('strong', {}, t.user ?? ''), el('span', { class: 'muted' }, [t.seder, t.dateHebrew].filter(Boolean).join(' · ')),
      el('span', { class: 'muted at-time' }, hebrewDateTime(t.at)),
      t.status === 'cancelled' ? el('span', { class: 'pill pill-none' }, 'בוטלה') : null),
    block(t.kind === 'add' ? 'נוספו' : 'נרשמו', t.marked.length ? `${t.marked.length} · ${t.marked.map(m => `${m.name}${m.status === 'late' ? ` (איחור${m.lateMinutes != null ? ` ${m.lateMinutes}` : ''})` : ''}`).join(', ')}` : null),
    block('הוחזרו', t.removed.length ? t.removed.map(m => `${m.name} (${STATUS_WORD[m.restored] ?? m.restored})`).join(', ') : null),
    block('לא זוהו', t.unknown.length ? t.unknown.map(u => `"${u}"`).join(', ') : null, 'at-warn'),
    block('לא בטוח', t.ambiguous.length ? t.ambiguous.map(a => `"${a.token}" (${a.candidates.slice(0, 3).join(' / ')})`).join('; ') : null, 'at-warn'),
    block('לא נרשמו', t.refused.length ? t.refused.map(x => `${x.name} (${x.reasonText})`).join(', ') : null, 'at-warn'),
    el('details', { class: 'at-more' }, el('summary', {}, 'ההודעה והאישור שנשלח'),
      el('div', { class: 'at-texts' }, el('div', {}, el('span', { class: 'field-label' }, 'ההודעה'), el('pre', { class: 'at-pre' }, t.text)),
        t.reply ? el('div', {}, el('span', { class: 'field-label' }, 'האישור'), el('pre', { class: 'at-pre' }, t.reply)) : null)),
    !nested && children.get(t.id)?.length ? el('ul', { class: 'at-list' }, children.get(t.id).map(c => entry(c, true))) : null);

  body.classList.add('at-page');
  body.append(
    el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'רשימות נוכחים שנשלחו בסמס או בוואטסאפ: מה נרשם, מה לא זוהה, והתיקונים ("בלי", "גם", "ביטול").'),
      el('div', { class: 'toolbar' }, fromPick, toPick,
        ctx.can('attendance.mark') ? button('רישום מרשימה', () => pasteDialog(), { iconName: 'list' }) : null,
        data.canManage ? button('הגדרות', () => settingsDialog(), { iconName: 'settings', variant: 'quiet' }) : null,
        data.canSimulate ? button('הודעה נכנסת לבדיקה', () => simulateDialog(), { iconName: 'message', variant: 'quiet' }) : null))),
    parents.length ? el('ul', { class: 'at-list' }, parents.map(t => entry(t))) : el('div', { class: 'card' }, emptyState('message', 'אין רשימות בתקופה הזו', 'רשימה שתישלח בסמס או בוואטסאפ תופיע כאן, עם מה שנרשם ומה שלא זוהה.')));
}

/** הדבקת רשימה: תצוגה מקדימה (מה יירשם, מה לא זוהה), ואחר כך רישום של מה שהוצג בדיוק */
function pasteDialog() {
  const text = textarea({ rows: 7, placeholder: 'נוכחים נ״ב אתמול:\nכהן מ"מ\nיוסי לוי\nשמוליק פרידמן - איחור 10', 'aria-label': 'הרשימה' });
  const out = el('div', { class: 'at-preview', 'aria-live': 'polite' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  let preview = null;
  const run = async () => {
    error.textContent = '';
    try {
      preview = await api('POST', '/api/attendance/text', { text: text.value, dryRun: true });
      out.replaceChildren(el('pre', { class: 'at-pre' }, preview.reply));
      writeBtn.disabled = !preview.marked.length;
    } catch (err) { preview = null; out.replaceChildren(); error.textContent = err.message; writeBtn.disabled = true; }
  };
  const writeBtn = button('רישום', async () => {
    if (!preview) return;
    try {
      const r = await api('POST', '/api/attendance/text', { text: text.value, sederId: preview.seder.id, date: preview.date, studentIds: preview.marked.map(m => ({ studentId: m.studentId, status: m.status, lateMinutes: m.lateMinutes })) });
      d.close();
      toast(`נרשמו ${r.marked.length} בנוכחות (${r.seder.name})`);
      go('/registrars', { tab: 'texts' }, { replace: true });
    } catch (err) { error.textContent = err.message; }
  }, { variant: 'primary', iconName: 'check', busyLabel: 'רושם…' });
  writeBtn.disabled = true;
  text.addEventListener('input', () => { writeBtn.disabled = true; preview = null; });
  const d = dialog({ title: 'רישום נוכחות מרשימה', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
    field('הרשימה', text, { hint: 'אפשר לכתוב בתחילה את הסדר והתאריך. בלי: הסדר שמתקיים עכשיו או זה שהסתיים לאחרונה. ראשי תיבות, קיצורים וכינויים מזוהים.' }),
    el('div', {}, button('תצוגה מקדימה', run, { iconName: 'eye', busyLabel: 'בודק…' })), out, error),
  actions: [writeBtn, button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

async function settingsDialog() {
  let s;
  try { s = await api('GET', '/api/attendance/text/settings'); } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const minutes = select([['30', 'חצי שעה'], ['60', 'שעה'], ['120', 'שעתיים'], ['240', 'ארבע שעות'], ['720', '12 שעות'], ['1440', 'יממה']], { value: String(s.correctMinutes) });
  const check = (label, on) => { const box = el('input', { type: 'checkbox', checked: on }); return { box, row: el('label', { class: 'check' }, box, label) }; };
  const sms = check('סמס', s.channels.sms), wa = check('וואטסאפ', s.channels.whatsapp), kw = check('רק הודעה שנפתחת ב"נוכחים" או בשם הסדר', s.requireKeyword);
  const error = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'רשימות נוכחים בהודעה: הגדרות', size: 'sm', body: el('div', { style: { display: 'grid', gap: '14px' } },
    field('אפשר לתקן בתשובה עד', minutes),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'ערוצים'), sms.row, wa.row),
    el('div', {}, kw.row, el('p', { class: 'field-hint' }, 'כבוי (ברירת מחדל): גם הודעה שכולה שמות (לפחות שניים, בלי סימן שאלה) נחשבת לרשימה. כל הודעה אחרת עוברת לבוט.')),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'מי רשאי: ההרשאה "רישום נוכחות מרשימה בסמס או בוואטסאפ" (ניהול ← משתמשים). למשגיחים היא פעילה, לרושמים רק אם הוספת.'), error),
  actions: [button('שמירה', async () => {
    try { await api('POST', '/api/attendance/text/settings', { correctMinutes: Number(minutes.value), requireKeyword: kw.box.checked, channels: { sms: sms.box.checked, whatsapp: wa.box.checked } }); d.close(); toast('ההגדרות נשמרו'); }
    catch (err) { error.textContent = err.message; }
  }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

/** בהדגמה: הודעה נכנסת מדומה ממספר של איש צוות, דרך המסלול האמיתי (רשימת נוכחות, ואם לא, הבוט) */
function simulateDialog() {
  const phone = input({ type: 'tel', dir: 'ltr', value: ctx.me?.phone ?? '', placeholder: '+1 212 555 0101', 'aria-label': 'מספר השולח' });
  const channel = select([['sms', 'סמס'], ['whatsapp', 'וואטסאפ']], { 'aria-label': 'ערוץ' });
  const text = textarea({ rows: 5, value: 'נוכחים:\n', 'aria-label': 'ההודעה' });
  const out = el('div', { 'aria-live': 'polite' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'הודעה נכנסת לבדיקה (הדגמה)', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'ההודעה עוברת בדיוק את המסלול של הודעה אמיתית. המספר צריך להיות של משתמש (ניהול ← משתמשים) עם ההרשאה.'),
    el('div', { class: 'form-grid' }, field('ממספר', phone), field('ערוץ', channel)), field('ההודעה', text), out, error),
  actions: [button('שליחה', async () => {
    error.textContent = '';
    try {
      const r = await api('POST', '/api/inbound/simulate', { phone: phone.value, channel: channel.value, text: text.value });
      out.replaceChildren(r.reply ? el('div', {}, el('span', { class: 'field-label' }, 'התשובה שנשלחה'), el('pre', { class: 'at-pre' }, r.reply))
        : el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('info'), 'זו לא רשימת נוכחות (או שלשולח אין הרשאה). ההודעה הועברה לבוט.'));
      if (r.reply) text.value = '';
    } catch (err) { error.textContent = err.message; }
  }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' }), button('סגירה', () => { d.close(); go('/registrars', { tab: 'texts' }, { replace: true }); }, { variant: 'quiet' })] });
}
