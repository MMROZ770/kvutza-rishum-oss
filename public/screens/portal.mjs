// מסך "האזור האישי": כל מה שהאזור האישי של ההורים עושה נשלט ונראה מכאן.
// כל לשונית היא כתובת: /portal (סקירה) · /portal/settings · /portal/messages · /portal/edits · /portal/notifications · /portal/blocks · /portal/log
// round 22: no tab "בקשות לאישור" (requests for approval are gone); an old link to it, or to any tab that is not there, opens the
// screen's first tab and the address becomes that tab's, without a message.
// מתג נשמר מיד; טקסט נשמר בכפתור "שמירה" שמופיע כשיש שינוי. פתיחה לכל ההורים מבקשת אישור.
import { el, api, load, icon, button, field, input, select, textarea, toast, dialog, confirmDialog, emptyState, hebrewDateTime, phoneLink } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { href, setParams, param } from '../nav.mjs';
import { screen } from './common.mjs';
import { switchRow, savedText } from './bot.mjs';
import { openFilterDialog, filterLookups, filterSummary } from '../filter-builder.mjs';
import { studentPicker } from './picker.mjs';
import { EDITOR_ROLES } from '../contact-checks.mjs';

const TABS = [['overview', 'סקירה', 'home', 'settings.manage'], ['settings', 'הגדרות', 'settings', 'settings.manage'], ['messages', 'הודעות להורים', 'message', 'messages.send'], ['edits', 'עריכות פרטים', 'edit', 'students.edit'],
  ['notifications', 'התראות', 'clock', 'settings.manage'], ['blocks', 'חסימות', 'key', 'settings.manage'], ['log', 'יומן', 'history', 'audit.view']];
const OPEN_TONE = { closed: 'pill-absent', pilot: 'pill-late', open: 'pill-present' };
const EDIT_STATUS = { pending: ['ממתינה לאישור', 'pill-late'], applied: ['הוחלה', 'pill-present'], rejected: ['נדחתה', 'pill-absent'], reverted: ['שוחזרה', 'pill-none'] };
const MESSAGE_STATE = { live: ['מוצגת עכשיו', 'pill-present'], future: ['מתוזמנת', 'pill-late'], ended: ['הסתיימה', 'pill-none'], paused: ['מושהית', 'pill-none'], orphan: ['לא מוצגת: הכותב אינו משתמש פעיל', 'pill-absent'] };
const DELIVERY_TONE = { sent: 'pill-present', failed: 'pill-absent', skipped: 'pill-none', pending: 'pill-late', awaiting: 'pill-late' };
const DELIVERY_TEXT = { sent: 'נשלח', failed: 'נכשל', skipped: 'דולג', pending: 'ממתין לשליחה', awaiting: 'ממתין לאישור' };
const CHANNEL_TEXT = { student: 'עותק לתלמיד' };
const KIND_TEXT = { daily: 'יומי', weekly: 'שבועי', monthly: 'חודשי', test: 'בדיקה', manual: 'ידני' };
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי'];
const section = (title, hint, ...children) => el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, title)),
  el('div', { class: 'card-body' }, hint ? el('p', { class: 'field-hint bt-section-hint' }, hint) : null, ...children));
const studentLink = (id, name) => (id ? el('a', { href: href(`/student/${encodeURIComponent(id)}`) }, name || id) : el('span', { class: 'muted' }, '—'));
const pill = (text, cls) => el('span', { class: `pill ${cls}` }, text);
/** תא בטבלה שהופכת לכרטיסים בטלפון צר (public/portal.css, .pt-cards): label הוא כותרת העמודה, שמוצגת בכרטיס */
const cell = (label, content, attrs = {}) => el('td', { 'data-label': label, ...attrs }, content);
const localInput = value => { if (!value) return ''; const d = new Date(value); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export function render(segments = []) {
  const allowed = TABS.filter(t => ctx.can(t[3]));
  const tab = allowed.some(t => t[0] === segments[0]) ? segments[0] : allowed[0]?.[0] ?? 'messages';
  // an old address (/portal/requests) or a tab this user does not have: the first tab, under its own address
  if (segments[0] && segments[0] !== tab) history.replaceState(null, '', href(tab === 'overview' ? '/portal' : `/portal/${tab}`));
  return screen('האזור האישי', async () => {
    const body = el('div', { class: 'bt-body', role: 'tabpanel' });
    const page = el('div', { class: 'page bt-page pt-page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'האזור האישי של ההורים'),
        el('p', { class: 'page-sub' }, 'ההורים והתלמידים רואים שם את מה שמופיע כאן, ורק את מה שהוגדר כאן. כל פעולה שלהם נרשמת, ואפשר לבטל אותה.'))),
      el('nav', { class: 'bt-tabs', 'aria-label': 'לשוניות האזור האישי' }, allowed.map(([k, label, ic]) => el('a', { class: 'bt-tab', href: href(k === 'overview' ? '/portal' : `/portal/${k}`), 'aria-current': k === tab ? 'page' : null, title: label }, icon(ic, { size: 17 }), el('span', {}, label)))),
      body);
    body.append(await ({ overview, settings, messages, edits, notifications, blocks, log })[tab]());
    return page;
  });
}

async function saveSettings(state, patch, { quiet = false } = {}) {
  try {
    const r = await api('POST', '/api/portal/settings', { settings: patch });
    state.settings = r.settings;
    if (!quiet) toast('נשמר');
    return true;
  } catch (e) { toast(e.message, { kind: 'error' }); return false; }
}

// ===== סקירה =====
async function overview() {
  const data = await load('/api/portal/overview', { fresh: true });
  const state = { settings: data.settings };
  const s = data.settings, c = data.counts;
  const tile = (label, value, link, tone = '') => el('a', { class: `pt-tile ${tone}`, href: href(link) }, el('strong', {}, String(value)), el('span', {}, label));
  const stateBox = el('div', { class: 'pt-state' });
  const drawState = () => {
    stateBox.replaceChildren(
      el('div', { class: 'pt-state-now' }, el('span', { class: 'muted' }, 'המצב עכשיו:'), pill(data.labels.open[state.settings.open], OPEN_TONE[state.settings.open])),
      el('div', { class: 'segmented', role: 'group', 'aria-label': 'מי נכנס לאזור האישי' }, Object.entries({ maintenance: 'סגור', closed: 'צוות בלבד', pilot: 'פיילוט', open: 'פתוח לכולם' }).map(([key, label]) =>
        el('button', { type: 'button', 'aria-pressed': String(state.settings.open === key), onclick: async () => {
          if (key === state.settings.open) return;
          if (key === 'maintenance' && !(await confirmDialog({ title: 'סגירת האזור האישי', confirmLabel: 'לסגור', danger: true,
            message: `מעכשיו אף אחד לא ייכנס, גם לא אנשי הצוות, חוץ מ־${state.settings.closedAllow.length} הכתובות שברשימה "מי נכנס כשהאזור האישי סגור" (לשונית "הגדרות"). מי שמחובר עכשיו יראה בבקשה הבאה שלו שהאזור האישי סגור (או הנוסח שבהגדרות). להמשיך?` }))) return;
          if (key === 'closed' && state.settings.open !== 'maintenance' && !(await confirmDialog({ title: 'האזור האישי לצוות בלבד', confirmLabel: 'לצוות בלבד', danger: true,
            message: 'מעכשיו רק אנשי צוות ייכנסו. הורים ותלמידים, גם מי שמחובר עכשיו, יראו בבקשה הבאה שלהם שהאזור האישי עוד לא נפתח. להמשיך?' }))) return;
          if (key === 'pilot' && state.settings.open === 'open' && !(await confirmDialog({ title: 'מעבר לפיילוט', confirmLabel: 'לעבור לפיילוט', danger: true,
            message: `רק ${state.settings.pilot.length} הכתובות שברשימת הפיילוט ייכנסו (ואנשי הצוות). כל השאר, גם מי שמחובר עכשיו, ייצאו בבקשה הבאה שלהם. להמשיך?` }))) return;
          if (key === 'open' && !(await confirmDialog({ title: 'פתיחת האזור האישי לכל ההורים והתלמידים', confirmLabel: 'לפתוח לכולם',
            message: 'מעכשיו כל הורה ותלמיד פעיל יכול להיכנס עם המייל (או הטלפון) שרשומים בכרטיס. אם דף התחזוקה של האתר עדיין מוצג, צריך להוריד גם אותו. להמשיך?' }))) return;
          if (await saveSettings(state, { open: key })) drawState();
        } }, label))),
      el('p', { class: 'field-hint' }, state.settings.open === 'maintenance' ? `אף אחד לא נכנס, גם לא אנשי הצוות, חוץ מ־${state.settings.closedAllow.length} הכתובות שברשימה "מי נכנס כשהאזור האישי סגור" (לשונית "הגדרות"). כל השאר רואים שהאזור האישי סגור (או הנוסח שכתבתם בהגדרות).`
        : state.settings.open === 'closed' ? 'רק אנשי צוות נכנסים (לבדיקות). הורה שמנסה להיכנס רואה שהאזור האישי עוד לא נפתח.'
        : state.settings.open === 'pilot' ? `נכנסים אנשי הצוות ו־${state.settings.pilot.length} הכתובות שברשימת הפיילוט (לשונית "הגדרות").` : 'כל הורה ותלמיד פעיל נכנס עם הכתובת שבכרטיס שלו.'));
  };
  drawState();
  return el('div', { class: 'bt-stack' },
    !data.portalKey ? el('div', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), 'המפתח של האזור האישי (RISHUM_PORTAL_TOKEN) לא מוגדר בשרת, ולכן האזור האישי לא יכול לקרוא מכאן.') : null,
    section('מי נכנס לאזור האישי', 'האזור האישי קורא הכל מכאן. כשהוא סגור, שום הורה לא נכנס גם אם האתר עצמו באוויר.', stateBox,
      el('div', { class: 'row-actions' }, el('a', { class: 'btn btn-quiet', href: s.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external', { size: 16 }), el('span', {}, 'לאתר האזור האישי')),
        s.login.staff ? button('כניסה כצוות (בלי קוד)', () => openPreview(null), { iconName: 'eye', variant: 'quiet' }) : null)),
    el('div', { class: 'pt-tiles' },
      ctx.can('students.edit') ? tile('עריכות שממתינות לאישור', c.pendingEdits, '/portal/edits', c.pendingEdits ? 'pt-tile-warn' : '') : null,
      tile('נכנסו היום', c.loginsToday, '/portal/log'), tile('נכנסו השבוע', c.loginsWeek, '/portal/log'),
      tile('הודעות שמוצגות עכשיו', c.liveMessages, '/portal/messages'), tile('מקבלים סיכום נוכחות', c.subscriptions, '/portal/notifications'), tile('חסימות', c.blocks, '/portal/blocks')));
}

/** "תצוגה כהורה": קישור חד פעמי שנפתח בלשונית חדשה */
export async function openPreview(studentId) {
  const tabRef = window.open('about:blank', '_blank');
  try {
    const r = await api('POST', '/api/portal/preview-link', { studentId });
    if (tabRef) { tabRef.opener = null; tabRef.location.href = r.url; } else location.href = r.url;
  } catch (e) { tabRef?.close(); toast(e.message, { kind: 'error' }); }
}

// ===== הגדרות =====
async function settings() {
  const data = await load('/api/portal/overview', { fresh: true });
  const state = { settings: data.settings };
  const s = () => state.settings;
  const sw = (label, hint, value, patch) => switchRow(label, hint, value, on => saveSettings(state, patch(on), { quiet: true }));
  /** שדה מייל שנשמר כשיוצאים ממנו. כתובת לא תקינה: הודעה, והערך הקודם חוזר. */
  const mailField = (label, get, patch, hint) => {
    const box = input({ type: 'email', dir: 'ltr', value: get(), maxlength: 254, autocomplete: 'off' });
    box.addEventListener('change', async () => { await saveSettings(state, patch(box.value.trim())); box.value = get(); });
    return field(label, box, { hint });
  };
  // רשימת הפיילוט: הוספה מהירה (בלי לשלוח את כל הרשימה), והרשימה כולה לעריכה
  const pilotHost = el('div', { class: 'field' });
  function drawPilot() {
    const add = input({ dir: 'ltr', placeholder: 'name@example.com', 'aria-label': 'כתובות להוספה לרשימת הפיילוט' });
    const addNow = async () => {
      const items = add.value.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
      if (!items.length) return;
      if (await saveSettings(state, { pilotAdd: items }, { quiet: true })) { toast(`נוסף. ברשימה ${state.settings.pilot.length} כתובות`); drawPilot(); }
    };
    add.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addNow(); } });
    pilotHost.replaceChildren(el('label', {}, 'רשימת הפיילוט'),
      el('p', { class: 'field-hint' }, 'כתובת מייל (או פלאפון של תלמיד) בכל שורה. במצב "פיילוט" רק הם נכנסים, מלבד הצוות. שורה שאינה כתובת תקינה: הרשימה לא נשמרת, ומוצג מה לתקן.'),
      el('div', { class: 'pt-inline' }, add, button('הוספה לרשימה', addNow, { size: 'sm', iconName: 'plus', busyLabel: 'מוסיף…' })),
      savedText(s().pilot.join('\n'), async v => { const ok = await saveSettings(state, { pilot: v.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean) }); if (ok) toast(`ברשימה ${state.settings.pilot.length} כתובות`); return ok; }, { rows: 5, maxlength: 20_000, label: 'רשימת הפיילוט', dir: 'ltr' }));
  }
  drawPilot();
  // round 21: who still enters when the portal is closed (the user: nobody, staff included, except whoever is named here)
  const closedHost = el('div', { class: 'field' }, el('label', {}, 'מי נכנס כשהאזור האישי סגור'),
    el('p', { class: 'field-hint' }, 'כתובת מייל או טלפון בכל שורה (איש צוות, הורה או תלמיד). במצב "סגור" רק הם נכנסים, וכל אחד כמו באזור אישי פתוח. כל השאר, גם אנשי הצוות, רואים שהאזור האישי סגור.'),
    savedText(s().closedAllow.join('\n'), async v => { const ok = await saveSettings(state, { closedAllow: v.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean) }); if (ok) toast(`ברשימה ${state.settings.closedAllow.length} כתובות`); return ok; },
      { rows: 3, maxlength: 20_000, label: 'מי נכנס כשהאזור האישי סגור' }));
  // אנשי קשר: שם גדול, תפקיד קטן. הרשימה נשמרת כולה בכל שינוי.
  const contactsHost = el('div', { class: 'pt-contacts' });
  let contacts = s().contacts.map(c => ({ ...c }));
  const saveContacts = async () => { const ok = await saveSettings(state, { contacts }, { quiet: true }); if (ok) { contacts = s().contacts.map(c => ({ ...c })); drawContacts(); toast('אנשי הקשר נשמרו'); } };
  function contactDialog(index) {
    const c = index == null ? { name: '', role: '', phone: '', whatsapp: false, email: '', groups: [], classes: [] } : contacts[index];
    const name = input({ value: c.name, maxlength: 80 }), role = input({ value: c.role ?? '', maxlength: data.labels.contactRoleMax ?? 60 }), phone = input({ value: c.phone ?? '', type: 'tel', dir: 'ltr' }), email = input({ value: c.email ?? '', type: 'email', dir: 'ltr' });
    const wa = el('input', { type: 'checkbox', checked: !!c.whatsapp });
    // round 15: who sees this contact. Nothing ticked = every family; otherwise only the families of a student in a ticked group or class
    const tick = (list, chosen) => list.map(x => ({ id: x.id, box: el('input', { type: 'checkbox', checked: (chosen ?? []).includes(x.id) }), name: x.name }));
    const gBoxes = tick(data.groups ?? [], c.groups), cBoxes = tick(data.classes ?? [], c.classes);
    const audience = el('fieldset', { class: 'form-section' }, el('legend', {}, 'למי מוצג'),
      el('p', { class: 'field-hint' }, 'בלי סימון: לכל המשפחות. עם סימון: רק למשפחות של תלמיד בקבוצה או בכיתה שסומנו (למשל המשגיח לקבוצה שלו, רב הכיתה לכיתה שלו).'),
      gBoxes.length ? el('div', { class: 'pt-checks' }, el('strong', {}, 'קבוצות: '), ...gBoxes.map(x => el('label', { class: 'check' }, x.box, x.name))) : null,
      cBoxes.length ? el('div', { class: 'pt-checks' }, el('strong', {}, 'כיתות: '), ...cBoxes.map(x => el('label', { class: 'check' }, x.box, x.name))) : null);
    const d = dialog({ title: index == null ? 'איש קשר חדש' : 'עריכת איש קשר', size: 'sm', body: el('div', { style: { display: 'grid', gap: '12px' } },
      field('שם (מוצג גדול)', name, { required: true }), field('תפקיד (מוצג קטן, מתחת לשם)', role, { hint: `עד ${data.labels.contactRoleMax ?? 60} תווים, כדי שייכנס בשורה או שתיים בטלפון` }), field('טלפון', phone, { hint: 'לא חובה' }),
      el('label', { class: 'check' }, wa, 'המספר זמין גם בוואטסאפ'), field('מייל', email, { hint: 'לא חובה' }), audience),
    actions: [button('שמירה', async () => {
      if (!name.value.trim()) { toast('צריך שם', { kind: 'error' }); return; }
      const next = { name: name.value.trim(), role: role.value.trim(), phone: phone.value.trim() || null, whatsapp: wa.checked, email: email.value.trim() || null,
        groups: gBoxes.filter(x => x.box.checked).map(x => x.id), classes: cBoxes.filter(x => x.box.checked).map(x => x.id) };
      if (index == null) contacts.push(next); else contacts[index] = next;
      d.close();
      await saveContacts();
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  const audienceText = c => {
    const names = [...(c.groups ?? []).map(id => (data.groups ?? []).find(g => g.id === id)?.name), ...(c.classes ?? []).map(id => (data.classes ?? []).find(x => x.id === id)?.name)].filter(Boolean);
    return names.length ? `מוצג רק ל: ${names.join(', ')}` : 'מוצג לכל המשפחות';
  };
  function drawContacts() {
    contactsHost.replaceChildren(contacts.length ? el('ul', { class: 'pt-list' }, contacts.map((c, i) => el('li', { class: 'pt-row' },
      el('div', { class: 'pt-row-main' }, el('strong', { class: 'pt-contact-name' }, c.name), c.role ? el('span', { class: 'muted' }, c.role) : null,
        el('span', { class: 'muted', dir: 'ltr' }, [c.phone, c.email].filter(Boolean).join(' · ')),
        el('span', { class: 'muted' }, audienceText(c))),
      el('div', { class: 'row-actions' },
        i > 0 ? button('למעלה', async () => { [contacts[i - 1], contacts[i]] = [contacts[i], contacts[i - 1]]; await saveContacts(); }, { variant: 'quiet', size: 'sm', ariaLabel: `העברת ${c.name} למעלה` }) : null,
        button('עריכה', () => contactDialog(i), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
        button('הסרה', async () => { contacts.splice(i, 1); await saveContacts(); }, { variant: 'quiet', size: 'sm', iconName: 'trash' }))))) : el('p', { class: 'muted' }, 'עוד לא הוגדרו אנשי קשר. בלי אנשי קשר הלשונית לא מוצגת להורים.'),
    el('div', { class: 'row-actions' }, button('הוספת איש קשר', () => contactDialog(null), { iconName: 'plus' })));
  }
  drawContacts();
  const n = s().notifications;
  const defFreq = select(Object.entries(data.labels.frequencies), { value: n.defaultFrequency });
  defFreq.addEventListener('change', async () => {
    if (defFreq.value !== 'off' && !(await confirmDialog({ title: 'סיכום נוכחות כברירת מחדל', confirmLabel: 'להפעיל',
      message: `כל הורה שלא בחר בעצמו יתחיל לקבל במייל סיכום נוכחות (${data.labels.frequencies[defFreq.value]}). הורה שכבר בחר, או שבחר "בלי התראות", לא ישתנה. להפעיל?` }))) { defFreq.value = s().notifications.defaultFrequency; return; }
    if (!(await saveSettings(state, { notifications: { defaultFrequency: defFreq.value } }))) defFreq.value = s().notifications.defaultFrequency;
  });
  const defTime = input({ type: 'time', value: n.defaultTime, style: { maxWidth: '130px' } });
  defTime.addEventListener('change', () => saveSettings(state, { notifications: { defaultTime: defTime.value } }));
  const defDay = select(WEEKDAYS.map((d, i) => [i, `יום ${d}`]), { value: n.defaultWeekday });
  defDay.addEventListener('change', () => saveSettings(state, { notifications: { defaultWeekday: Number(defDay.value) } }));
  // כניסה בסמס: לפני שמדליקים, אילו טלפונים רשומים אצל שני תלמידים או שווים לטלפון של הורה (Q4)
  const phoneHost = el('div', { class: 'pt-phone-check', role: 'status' });
  async function drawPhones() {
    phoneHost.replaceChildren(el('p', { class: 'field-hint' }, 'בודק את הטלפונים של התלמידים…'));
    let r;
    try { r = await api('GET', '/api/portal/phone-check'); } catch (e) { phoneHost.replaceChildren(el('p', { class: 'field-hint' }, e.message)); return; }
    const bad = r.shared.length + r.parent.length;
    phoneHost.replaceChildren(...[
      el('p', { class: bad ? 'pt-flags' : 'field-hint' }, bad ? icon('alert', { size: 15 }) : null,
        bad ? `נבדקו ${r.checked} טלפונים של תלמידים (גם הנוספים): ${r.shared.length} רשומים אצל יותר מתלמיד אחד (נכנסים לכולם), ו־${r.parent.length} שווים לטלפון של הורה. סמס מכניס את מי שמחזיק במספר, ולכן כדאי לבדוק אותם לפני שמדליקים.`
          : `נבדקו ${r.checked} טלפונים של תלמידים (גם הנוספים): אין טלפון שרשום אצל שני תלמידים, ואין טלפון ששווה לטלפון של הורה.`),
      bad ? el('ul', { class: 'pt-list pt-phone-list' },
        ...r.shared.map(x => el('li', { class: 'pt-row' }, el('bdi', { dir: 'ltr' }, x.phone), el('span', {}, ' · אצל: '), ...x.students.flatMap((st, i) => [i ? ', ' : '', studentLink(st.id, st.name)]))),
        ...r.parent.map(x => el('li', { class: 'pt-row' }, el('bdi', { dir: 'ltr' }, x.phone), el('span', {}, ` · ${x.studentField ?? 'הטלפון'} של `), studentLink(x.student.id, x.student.name), el('span', {}, ` הוא גם ${x.field} של `), studentLink(x.of.id, x.of.name)))) : null].filter(Boolean));
  }
  // הורים לפי קבוצה (Q2): מתג לכל קבוצה. כבוי = ההורים של התלמידים בקבוצה לא נכנסים; התלמיד עצמו נכנס
  const groupSwitches = (data.groups ?? []).map(g => switchRow(`ההורים של "${g.name}" נכנסים`, null, !s().login.parentsOffGroups.includes(g.id), on => {
    const next = new Set(s().login.parentsOffGroups);
    if (on) next.delete(g.id); else next.add(g.id);
    return saveSettings(state, { login: { parentsOffGroups: [...next] } }, { quiet: true });
  }));
  drawPhones();
  // שדה מספר בהגדרות (שעת הפרסום, מיילים בדקה)
  const numberField = (label, get, patch, min, max, hint) => {
    const box = input({ type: 'number', min, max, value: get(), inputmode: 'numeric', style: { maxWidth: '110px' } });
    box.addEventListener('change', async () => { await saveSettings(state, patch(Number(box.value))); box.value = get(); });
    return field(label, box, { hint });
  };
  const url = input({ value: s().url, dir: 'ltr', type: 'url' });
  url.addEventListener('change', async () => { await saveSettings(state, { url: url.value.trim() }); url.value = s().url; });
  return el('div', { class: 'bt-stack' },
    section('מה מוצג להורים ולתלמידים', 'חלק שכבוי לא נשלח לאזור האישי בכלל.', ...Object.entries(data.labels.sections).map(([key, label]) => sw(label, data.labels.sectionHints?.[key] ?? null, s().show[key], on => ({ show: { [key]: on } }))),
      numberField('מאיזו שעה ההורים רואים את הרישום של היום', () => s().show.publishHour, h => ({ show: { publishHour: h } }), 0, 23, 'שעון ניו יורק, 0 עד 23 (ברירת המחדל 23:00). עד אז המשגיח עוד מאשר את הרישום, ולכן ההורים רואים את היום רק אחרי השעה הזו: בכרטיס, בסיכום להורדה ובסיכומים התקופתיים.')),
    section('כניסה', null,
      sw('תלמיד נכנס גם בקוד בסמס', 'לפי הפלאפון האמריקאי שבכרטיס שלו. כבוי (ברירת המחדל): רק עם כתובת מייל. להדליק רק אחרי שהבדיקה כאן למטה נקייה.', s().login.sms, on => ({ login: { sms: on } })),
      phoneHost,
      // task 4.4 (R1): a fixed rule, with no switch (src/portal-core.mjs)
      el('div', { class: 'field' }, el('label', {}, 'תלמיד מושהה'), el('p', { class: 'field-hint' }, 'כלל קבוע, בלי מתג: תלמיד מושהה וההורים שלו לא נכנסים לאזור האישי, ולא נשלחים עליו סיכומים. בכניסה הם מקבלים אותה תשובה כמו כתובת שאינה רשומה, ומי שכבר מחובר חוזר למסך הכניסה. "תצוגה כהורה" עובדת.')),
      el('div', { class: 'field' }, el('label', {}, 'הורים לפי קבוצה'), el('p', { class: 'field-hint' }, 'כבוי: ההורים של התלמידים בקבוצה לא נכנסים לאזור האישי, והתלמיד עצמו נכנס, וגם הודעות להורים לא מגיעות אליהם. כך כברירת מחדל ב"בוגרי קבוצה", כמו באזור האישי הישן. להורים של תלמיד אחד אפשר להתיר כניסה מכרטיס התלמיד.'), ...groupSwitches),
      field('הכתובת של האזור האישי', url, { hint: 'משמשת לקישורים בהודעות ול"תצוגה כהורה".' }),
      el('div', { class: 'field' }, el('label', {}, 'נוסח למסך הכניסה כשהאזור האישי סגור'), savedText(s().closedText, v => saveSettings(state, { closedText: v }), { rows: 2, maxlength: 300, placeholder: 'האזור האישי עדיין לא נפתח. נעדכן כשייפתח.', label: 'נוסח כשסגור' })),
      pilotHost, closedHost),
    // round 22: a fixed rule, with no switch (src/portal-profile.mjs); only "details" above, or an edit block, closes the editing
    section('עריכת פרטים', 'כלל קבוע, בלי מתג: הורים, תלמידים ואנשי צוות רק משלימים פרטים שחסרים (סימן העיפרון מוצג רק ליד שדה ריק). העריכה נסגרת רק כש"פרטי התלמיד וההורים" כבוי למעלה, או בחסימה של עריכת פרטים (לשונית "חסימות"). מה שנוסף נשמר מיד, בלי המתנה לאישור, ונרשם בלשונית "עריכות פרטים", ושם אפשר לשחזר אותו. טלפון או מייל חדשים פותחים כניסה מיד. תמונה אפשר להעלות רק כשאין לתלמיד תמונה. שינוי או מחיקה של פרט קיים, וגם החלפה של תמונה, רק בפנייה במייל להנהלה.'),
    section('סיכום נוכחות להורים', 'ברירת המחדל: כל יום ראשון ב־07:00 שעון ניו יורק, על השבוע שעבר (ראשון עד שבת); כשבאותו שבוע הסתיים חודש, באותו מסמך גם הסיכום החודשי. הורה יכול לבחור אחרת. לא נשלח דבר בשבת ובחג.',
      sw('הורים יכולים לקבל סיכום נוכחות', 'כבוי (ברירת המחדל): שום סיכום לא נשלח, וההגדרות של ההורים נשמרות.', n.enabled, on => ({ notifications: { enabled: on } })),
      sw('השבוע שהוכן מחכה לאישור', 'דלוק (ברירת המחדל): בכל שבוע הסיכומים מוכנים ומחכים בלשונית "התראות" עד שמאשרים. כבוי: נשלחים לבד.', n.requireApproval, on => ({ notifications: { requireApproval: on } })),
      sw('שליחה במייל', 'קובץ PDF על נייר המכתבים של הישיבה.', n.email, on => ({ notifications: { email: on } })),
      sw('עותק לתלמיד במייל', 'דלוק (ברירת המחדל): התלמיד מקבל עותק, שנפתח ב"לכבוד התלמיד" ושמו המלא.', n.copyToStudent, on => ({ notifications: { copyToStudent: on } })),
      sw('תלמיד יכול לבחור שהסיכום שלו יישלח גם להורים', 'דלוק (ברירת המחדל): בלשונית "התראות" של התלמיד.', n.studentToParents, on => ({ notifications: { studentToParents: on } })),
      sw('שליחה בוואטסאפ', 'דלוק (ברירת המחדל): לכל מספר שההורה כתב. התבנית צריכה אישור של Meta (בלשונית "התראות").', n.whatsapp, on => ({ notifications: { whatsapp: on } })),
      sw('ברירת המחדל רק למי שכבר נכנס', 'דלוק (ברירת המחדל): הורה שלא בחר מקבל לפי ברירת המחדל רק אם כבר נכנס לאזור האישי פעם, כדי שכתובת שגויה בכרטיס לא תקבל את הנוכחות של תלמיד.', n.onlySignedIn, on => ({ notifications: { onlySignedIn: on } })),
      el('div', { class: 'pt-grid' }, numberField('מיילים בדקה', () => s().notifications.ratePerMinute, v => ({ notifications: { ratePerMinute: v } }), 1, 60, 'ברירת המחדל 20. Gmail מרשה עד 60 בדקה ו־2,000 ביום.')),
      el('div', { class: 'pt-grid' }, field('ברירת מחדל למי שלא בחר', defFreq, { hint: '"בלי התראות": רק מי שביקש מקבל.' }), field('שעה', defTime, { hint: 'שעון ניו יורק (ברירת המחדל 07:00)' }), field('יום (לסיכום שבועי)', defDay))),
    section('אנשי קשר', 'מוצגים להורים כרשימת אנשי קשר: השם גדול, והתפקיד קטן מתחתיו. הסדר כאן הוא הסדר שם.',
      contactsHost));
}

// ===== הודעות להורים =====
async function messages() {
  const host = el('div', { class: 'bt-stack' });
  async function draw() {
    const data = await api('GET', '/api/portal/messages');
    host.replaceChildren(section('הודעות להורים ולתלמידים', 'ההודעה מוצגת בראש התיק באזור האישי, למי שנבחר, עד שלוחצים "הבנתי". כאן רואים גם מי כבר ראה אותה.',
      el('div', { class: 'row-actions' }, button('הודעה חדשה', () => messageDialog(null, data.labels, draw), { variant: 'primary', iconName: 'plus' }),
        data.canManage ? button('ההודעות האוטומטיות של האזור האישי הישן', async () => {
          if (!(await confirmDialog({ title: 'ההודעות האוטומטיות של האזור האישי הישן', confirmLabel: 'ליצור מושהות',
            message: 'שלוש הודעות ייווצרו מושהות, בנוסח של האזור האישי הישן: מילה טובה למי שנוכח ביותר מ־85% מתחילת השנה, תזכורת למי שאין לו טלפון אמריקאי, והתראה על נוכחות מתחת ל־15%. אף אחת לא תוצג עד שתפעילו אותה. את ההתראה כדאי להפעיל רק בנוסח שההנהלה אישרה.' }))) return;
          try {
            const r = await api('POST', '/api/portal/messages/legacy-notices', {});
            toast(r.notices.map(x => x.created ? `"${x.title}": נוצרה מושהית (${x.students} תלמידים)` : `"${x.title}": כבר קיימת`).join('. '), { duration: 10_000 });
            await draw();
          } catch (e) { toast(e.message, { kind: 'error' }); }
        }, { variant: 'quiet', iconName: 'history' }) : null),
      data.messages.length ? el('ul', { class: 'pt-list' }, data.messages.map(m => el('li', { class: 'pt-row' },
        el('div', { class: 'pt-row-main' },
          el('div', { class: 'pt-row-title' }, el('strong', {}, m.title), pill(...MESSAGE_STATE[m.state]), m.tone !== 'info' ? pill(m.toneText, m.tone === 'praise' ? 'pill-present' : 'pill-late') : null),
          el('p', { class: 'pt-body-text' }, m.body),
          el('p', { class: 'muted' }, [m.audienceText, m.students != null ? `${m.students} תלמידים` : null, `רואים: ${m.who.map(w => data.labels.who[w]).join(' ו')}`, m.frequencyText].filter(Boolean).join(' · ')),
          el('p', { class: 'muted' }, [`נכתבה על ידי ${m.createdBy ?? ''}`, hebrewDateTime(m.createdAt), m.endsAt ? `עד ${hebrewDateTime(m.endsAt)}` : 'בלי מועד סיום', `ראו: ${m.seen}`, m.dismissed ? `סגרו: ${m.dismissed}` : null].filter(Boolean).join(' · '))),
        el('div', { class: 'row-actions' },
          button('מי ראה', () => receiptsDialog(m.id, draw), { variant: 'quiet', size: 'sm', iconName: 'eye' }),
          m.state === 'orphan' && data.canManage ? button('לקחת אליי', async () => {
            if (!(await confirmDialog({ title: 'לקחת את ההודעה אליך', confirmLabel: 'לקחת', message: `ההודעה "${m.title}" לא מוצגת כי מי שכתב אותה אינו משתמש פעיל. אחרי שתיקח אותה היא תוצג שוב, לתלמידים שבהיקף שלך.` }))) return;
            try { await api('POST', '/api/portal/messages/take', { id: m.id }); toast('ההודעה עברה אליך ומוצגת שוב'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm' }) : null,
          button('עריכה', () => messageDialog(m, data.labels, draw), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
          button(m.active ? 'השהיה' : 'הפעלה', async () => { try { await api('POST', '/api/portal/messages/save', { id: m.id, active: !m.active }); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { variant: 'quiet', size: 'sm' }),
          button('מחיקה', async () => {
            if (!(await confirmDialog({ title: 'מחיקת הודעה', message: `ההודעה "${m.title}" תימחק ולא תוצג יותר.`, confirmLabel: 'מחיקה', danger: true }))) return;
            try { await api('POST', '/api/portal/messages/delete', { id: m.id }); toast('ההודעה נמחקה'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm', iconName: 'trash' })))))
        : emptyState('message', 'עוד לא נכתבו הודעות', 'הודעה יכולה להיות לכולם, לתלמידים שנבחרו, או לפי הסינון המתקדם.')));
  }
  await draw();
  return host;
}

async function receiptsDialog(id, onChange) {
  let r;
  try { r = await api('GET', `/api/portal/messages/receipts?id=${id}`); } catch (e) { toast(e.message, { kind: 'error' }); return; }
  const edited = r.message.contentChangedAt;
  const d = dialog({ title: `מי ראה: ${r.exampleTitle}`, size: 'md', body: el('div', { class: 'pt-form' },
    edited ? el('p', { class: 'field-hint' }, `הנוסח שונה ב־${hebrewDateTime(edited)}. מי שמסומן "לפני השינוי" ראה רק את הנוסח הקודם.`) : null,
    r.more ? el('p', { class: 'field-hint' }, `מוצגות 1,000 השורות האחרונות מתוך ${r.total}.`) : null,
    r.seen.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table pt-table pt-cards' },
      el('thead', {}, el('tr', {}, ['מי', 'תלמיד', 'ראה לראשונה', 'פעמים', 'סגר'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, r.seen.map(x => el('tr', {}, cell('מי', el('bdi', { dir: 'ltr' }, x.viewer)), cell('תלמיד', studentLink(x.studentId, x.studentName)),
        cell('ראה לראשונה', [hebrewDateTime(x.firstSeenAt), x.beforeEdit ? el('span', { class: 'pill pill-late' }, 'לפני השינוי') : null]),
        cell('פעמים', String(x.views), { class: 'num' }), cell('סגר', x.dismissedAt ? hebrewDateTime(x.dismissedAt) : '—'))))))
      : el('p', { class: 'muted' }, 'עוד אף אחד לא ראה את ההודעה.')),
  actions: [r.seen.length ? button('להציג שוב לכולם', async () => {
    if (!(await confirmDialog({ title: 'להציג שוב לכולם', confirmLabel: 'להציג שוב', message: 'כל מי שכבר ראה את ההודעה או סגר אותה יראה אותה שוב, עד שילחץ "הבנתי". הרשימה "מי ראה" מתחילה מחדש. להמשיך?' }))) return;
    try { const out = await api('POST', '/api/portal/messages/reshow', { id }); d.close(); toast(`ההודעה תוצג שוב (${out.cleared} שורות נמחקו מ"מי ראה")`); await onChange?.(); } catch (e) { toast(e.message, { kind: 'error' }); }
  }, { variant: 'quiet', iconName: 'refresh' }) : null, button('סגירה', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
}

async function messageDialog(m, labels, onSaved) {
  const editing = !!m;
  const title = input({ value: m?.title ?? '', maxlength: 120 });
  const body = textarea({ rows: 4, maxlength: 2000 });
  body.value = m?.body ?? '';
  const state = { tone: m?.tone ?? 'info', who: new Set(m?.who ?? ['parent', 'student']), audience: m?.audience ?? { kind: 'all' } };
  const segmented = (label, options, current, onPick) => el('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([key, text]) =>
    el('button', { type: 'button', 'aria-pressed': String(key === current()), onclick: e => { onPick(key); for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); } }, text)));
  const placeholders = el('div', { class: 'pt-chips' }, el('span', { class: 'muted' }, 'אפשר לשלב:'), Object.keys(labels.placeholders ?? {}).map(p =>
    el('button', { type: 'button', class: 'chip-btn', onclick: () => { body.setRangeText(p, body.selectionStart, body.selectionEnd, 'end'); body.focus(); } }, p)));
  const whoBoxes = Object.entries(labels.who).map(([key, text]) => { const box = el('input', { type: 'checkbox', checked: state.who.has(key) }); box.addEventListener('change', () => { if (box.checked) state.who.add(key); else state.who.delete(key); }); return [box, el('label', { class: 'check' }, box, text)]; });
  const whoAll = on => { for (const [box] of whoBoxes) { box.checked = on; } state.who = new Set(on ? Object.keys(labels.who) : []); };
  // ===== למי =====
  const audienceHost = el('div', { class: 'pt-audience' });
  const count = el('p', { class: 'field-hint', role: 'status' });
  let students = null, views = null, lookups = null, lists = null;
  const chosen = new Set(state.audience.kind === 'students' ? state.audience.studentIds : []);
  async function refreshCount() {
    count.textContent = 'בודק כמה תלמידים…';
    try {
      const a = currentAudience();
      if ((a.kind === 'students' && !a.studentIds.length) || (a.kind === 'filter' && !a.filter) || (a.kind === 'view' && !a.viewId) || (a.kind === 'list' && !a.listId)) { count.textContent = ''; return; }
      const r = await api('POST', '/api/portal/messages/preview', { audience: a, text: `${title.value}\n${body.value}`, id: m?.id ?? null });
      const missing = (r.missing ?? []).map(x => `ל־${x.count} מהם חסר ${x.label}`).join(', ');
      count.textContent = [`${r.count} תלמידים${r.count && r.count <= 60 ? `: ${r.names.join(', ')}` : ''}`, missing ? `שימו לב: ${missing}` : null,
        r.studentsOnly ? `${r.studentsOnly} מהם בקבוצה שסגורה להורים: שם ההודעה מגיעה לתלמיד בלבד` : null,
        r.author ? `(הקהל נספר לפי ההיקף של ${r.author}, שכתב את ההודעה)` : null].filter(Boolean).join('. ');
    } catch (e) { count.textContent = e.message; }
  }
  const currentAudience = () => (state.audience.kind === 'students' ? { kind: 'students', studentIds: [...chosen] } : state.audience);
  async function drawAudience() {
    const kind = state.audience.kind;
    if (kind === 'students') {
      students ??= (await api('GET', '/api/portal/students')).students;
      audienceHost.replaceChildren(studentPicker({ all: students, chosen, onChange: refreshCount }));
    } else if (kind === 'filter') {
      lookups ??= await filterLookups();
      const open = () => openFilterDialog({ title: 'למי ההודעה: סינון מתקדם', value: state.audience.filter ?? null, hint: 'ההודעה תוצג לתלמידים שמתאימים לסינון בכל רגע (הסינון נבדק מחדש).', onApply: f => { state.audience = { kind: 'filter', filter: f }; drawAudience(); } });
      audienceHost.replaceChildren(state.audience.filter ? filterSummary(state.audience.filter, lookups, { onEdit: open }) : button('בחירת סינון', open, { iconName: 'filter' }));
    } else if (kind === 'view') {
      views ??= (await api('GET', '/api/views')).views.filter(v => v.filterText);
      const sel = select([['', views.length ? 'בחירת תצוגה שמורה' : 'אין תצוגות שמורות עם סינון מתקדם'], ...views.map(v => [v.id, `${v.name}${v.shared ? ' (משותפת)' : ''}`])], { value: state.audience.viewId ?? '' });
      sel.addEventListener('change', () => { state.audience = { kind: 'view', viewId: sel.value ? Number(sel.value) : null }; hint.textContent = views.find(v => String(v.id) === sel.value)?.filterText ?? ''; refreshCount(); });
      const hint = el('p', { class: 'field-hint' }, views.find(v => v.id === state.audience.viewId)?.filterText ?? '');
      audienceHost.replaceChildren(sel, hint);
    } else if (kind === 'list') {
      lists ??= (await api('GET', '/api/tracking?owner=all')).lists;
      const sel = select([['', lists.length ? 'בחירת רשימת מעקב' : 'אין רשימות מעקב שלך או שמשותפות איתך'], ...lists.map(l => [l.id, `${l.title} (${l.studentIds?.length ?? 0})`])], { value: state.audience.listId ?? '' });
      sel.addEventListener('change', () => { state.audience = { kind: 'list', listId: sel.value ? Number(sel.value) : null }; refreshCount(); });
      audienceHost.replaceChildren(sel, el('p', { class: 'field-hint' }, 'התלמידים שברשימה בכל רגע (תלמיד שנוסף לרשימה רואה את ההודעה), בתוך ההיקף שלך.'));
    } else audienceHost.replaceChildren(el('p', { class: 'field-hint' }, 'כל התלמידים הפעילים (שבהיקף שלך).'));
    refreshCount();
  }
  // מה ששולב בטקסט משפיע על "חסר": בודקים שוב כשיוצאים מהשדה
  title.addEventListener('change', () => refreshCount());
  body.addEventListener('change', () => refreshCount());
  const starts = input({ type: 'datetime-local', value: localInput(m?.startsAt) });
  const ends = input({ type: 'datetime-local', value: localInput(m?.endsAt) });
  const d = dialog({ title: editing ? 'עריכת הודעה' : 'הודעה חדשה להורים ולתלמידים', size: 'lg', body: el('div', { class: 'pt-form' },
    field('כותרת', title, { required: true }),
    field('תוכן ההודעה', body, { required: true }), placeholders,
    el('div', { class: 'field' }, el('label', {}, 'סוג'), segmented('סוג ההודעה', Object.entries(labels.tone), () => state.tone, k => { state.tone = k; })),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'למי'),
      segmented('למי ההודעה', Object.entries(labels.audience), () => state.audience.kind, k => { state.audience = k === 'students' ? { kind: 'students', studentIds: [...chosen] } : { kind: k }; drawAudience(); }),
      audienceHost, count),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מי רואה'), el('div', { class: 'row-actions' }, whoBoxes.map(([, label]) => label),
      button('בחר הכל', () => whoAll(true), { variant: 'quiet', size: 'sm' }), button('נקה', () => whoAll(false), { variant: 'quiet', size: 'sm' }))),
    // task 4.4 (R1): no choice of frequency: every message waits for "הבנתי"
    el('div', { class: 'pt-grid' }, field('מתי להתחיל להציג', starts, { hint: 'ריק = מעכשיו' }), field('עד מתי', ends, { hint: 'ריק = בלי מועד סיום' })),
    el('p', { class: 'field-hint' }, 'ההודעה מוצגת להורים ולתלמיד עד שלוחצים "הבנתי".')),
  actions: [button('שמירה', async () => {
    try {
      const r = await api('POST', '/api/portal/messages/save', { id: m?.id, title: title.value, body: body.value, tone: state.tone, who: [...state.who], audience: currentAudience(),
        startsAt: starts.value ? new Date(starts.value).toISOString() : (editing ? undefined : ''), endsAt: ends.value ? new Date(ends.value).toISOString() : null });
      d.close();
      // מה שנשמר בפועל: למי ולכמה תלמידים, ותלמידים שהוסרו מהרשימה כי כבר אינם קיימים
      toast([`${editing ? 'ההודעה עודכנה' : 'ההודעה נשמרה'}: ${r.audienceText}, ${r.students} תלמידים`, r.dropped ? `${r.dropped} תלמידים שכבר אינם קיימים הוסרו מהרשימה` : null,
        ...(r.missing ?? []).map(x => `ל־${x.count} תלמידים חסר ${x.label}`), r.studentsOnly ? `ל־${r.studentsOnly} מהם (קבוצה שסגורה להורים) רק התלמיד יראה אותה` : null].filter(Boolean).join('. '), { duration: 8000 });
      await onSaved();
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }, { variant: 'primary', busyLabel: 'שומר…' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  await drawAudience();
}

// ===== עריכות פרטים =====
// Opens on "all", with no "waiting" choice (the user, 2026-11-23): what is filled in now is saved at once, and an old edit that
// still waits is shown in "all" with its approve and reject buttons. An old link with ?status=pending opens "all" too.
// Task 4.7 (2026-11-25): every edit says who made it (by the card: ?who= filters) and when; an edit from the old portal also who
// made it there, when, and the last decision there. Task 6.10: a parent's e-mail or phone that is the student's own is marked.
const EDIT_FILTERS = [['all', 'הכל'], ['applied', 'הוחלו'], ['rejected', 'נדחו'], ['reverted', 'שוחזרו']];
async function edits() {
  const host = el('div', { class: 'bt-stack' });
  const status = EDIT_FILTERS.some(([key]) => key === param('status')) ? param('status') : 'all';
  let who = EDITOR_ROLES.some(([key]) => key === param('who')) ? param('who') : '';
  let rows = [], more = false;
  async function fetchPage(reset) {
    const q = new URLSearchParams(Object.entries({ status: status === 'all' ? '' : status, who, before: reset || !rows.length ? '' : rows.at(-1).id }).filter(([, v]) => v));
    const data = await api('GET', `/api/portal/edits${[...q].length ? `?${q}` : ''}`);
    rows = reset ? data.edits : [...rows, ...data.edits];
    more = !!data.more;
  }
  async function decide(id, decision, extra = {}) {
    try {
      let r = await api('POST', '/api/portal/edits/decide', { id, decision, ...extra });
      if (r.conflict) {
        // פרט שהשתנה בכרטיס מאז שההורה ביקש: מראים את שני הערכים, ומאשרים רק אם רוצים
        const ok = await confirmDialog({ title: r.message || 'הפרט שונה בכרטיס מאז. לאשר בכל זאת?', confirmLabel: 'לאשר בכל זאת', danger: true,
          message: `${r.conflicts.map(c => `${c.label}: בכרטיס עכשיו "${c.current ?? 'ריק'}", וההורה ביקש "${c.to ?? 'למחוק'}"`).join('. ')}. באישור, הערך של ההורה נכתב בכרטיס, ו"שחזור" יחזיר את מה שכתוב שם עכשיו.` });
        if (!ok) return;
        r = await api('POST', '/api/portal/edits/decide', { id, decision, force: true });
      }
      toast(decision === 'approve' ? 'העריכה אושרה ונשמרה בכרטיס' : decision === 'reject' ? 'העריכה נדחתה' : r.skipped?.length ? `שוחזר. לא שוחזרו (שונו שוב מאז): ${r.skipped.join(', ')}` : 'העריכה שוחזרה');
      await fetchPage(true); draw();
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }
  /** who made it in the old portal and when (a field of an imported edit that two people wrote there has its own) */
  const legacyWho = l => [l.roleText, l.actor ? el('bdi', { dir: 'ltr' }, l.actor) : null, l.atText].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]));
  /** who made the edit and when: by the card (a pill), the address for whoever may see it, the time; for the old portal, its own line */
  function whoTitle(e) {
    if (e.viewerKind === 'legacy') return [el('span', { class: 'muted' }, e.relationLabel), pill(e.whoText, 'pill-none'), e.legacy?.actor ? el('bdi', { class: 'muted', dir: 'ltr' }, e.legacy.actor) : null];
    return [pill(e.whoText, 'pill-none'), e.viewer ? el('bdi', { class: 'muted', dir: 'ltr' }, e.viewer) : null, el('span', { class: 'muted' }, hebrewDateTime(e.createdAt))];
  }
  function legacyLines(e) {
    if (e.viewerKind !== 'legacy') return null;
    const l = e.legacy;
    if (!l) return el('p', { class: 'muted' }, `לא נמצא באזור האישי הישן מי ערך ומתי · יובאה ${hebrewDateTime(e.createdAt)}`);
    return [el('p', { class: 'muted' }, l.fields ? 'נערכה באזור האישי הישן (כל פרט ומי ערך אותו, למטה)' : `נערכה באזור האישי הישן ${l.atText ?? 'בזמן לא ידוע'}`, ` · יובאה ${hebrewDateTime(e.createdAt)}`),
      l.decisionText ? el('p', { class: 'muted' }, `ההחלטה באזור האישי הישן: ${l.decisionText}`, l.decidedAtText ? ` · ${l.decidedAtText}` : null, l.decidedBy ? [' · ', el('bdi', { dir: 'ltr' }, l.decidedBy)] : null)
        : el('p', { class: 'muted' }, 'באזור האישי הישן לא הוחלט עליה')];
  }
  function draw() {
    const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'אילו עריכות להציג' }, EDIT_FILTERS.map(([key, label]) =>
      el('a', { class: 'seg-link', href: href('/portal/edits', { status: key === 'all' ? null : key, who: who || null }), 'aria-current': key === status ? 'true' : null }, label)));
    // who made it, by the card: a choice of its own, kept in the address (?who=)
    const whoPick = select([['', 'מי ערך: כולם'], ...EDITOR_ROLES.map(([key, label]) => [key, `מי ערך: ${label}`])], { value: who, 'aria-label': 'מי ערך', style: { width: 'auto' } });
    whoPick.addEventListener('change', async () => { who = whoPick.value; setParams({ who }); await fetchPage(true); draw(); });
    host.replaceChildren(section('עריכות פרטים מהאזור האישי', 'כל עריכה נשמרת כאן עם הערך הקודם, ועריכה שהוחלה אפשר לשחזר. מה שהורים ותלמידים משלימים נשמר מיד, בלי המתנה, ומופיע ב"הוחלו". עריכה שממתינה (ישנה, או מהאזור האישי הישן) לא שינתה דבר עד שמאשרים אותה. ליד כל עריכה: מי ערך (לפי הכתובת או הטלפון שבכרטיס) ומתי.',
      el('div', { class: 'row-actions', style: { flexWrap: 'wrap', alignItems: 'center' } }, seg, whoPick),
      rows.length ? el('ul', { class: 'pt-list' }, rows.map(e => el('li', { class: 'pt-row' },
        el('div', { class: 'pt-row-main' },
          el('div', { class: 'pt-row-title' }, studentLink(e.studentId, e.studentName), pill(...EDIT_STATUS[e.status]), whoTitle(e)),
          legacyLines(e),
          e.flagText.length ? el('p', { class: 'pt-flags' }, icon('alert', { size: 15 }), `${e.status === 'pending' ? 'ממתינה כי' : 'סומנה כי'}: ${e.flagText.join(' · ')}`) : null,
          el('dl', { class: 'pt-changes' }, e.changes.map(c => el('div', {}, el('dt', {}, c.label), el('dd', {}, el('span', { class: 'pt-from', dir: 'auto' }, c.from ?? '(ריק)'), ' ← ', el('strong', { dir: 'auto' }, c.to ?? '(נמחק)'),
            c.stale ? el('span', { class: 'pt-stale' }, ' · בכרטיס עכשיו: ', el('bdi', { dir: 'auto' }, c.current ?? '(ריק)')) : null,
            c.sameAsStudent ? el('span', { class: 'pt-stale' }, ' · ', icon('alert', { size: 14 }), ' ', c.sameAsStudent) : null,
            e.legacy?.fields?.[c.field] ? el('span', { class: 'muted' }, ' · ', legacyWho(e.legacy.fields[c.field])) : null)))),
          e.hasPhoto ? el('div', { class: 'pt-photos' }, e.hasPrevPhoto ? el('figure', {}, el('img', { src: `/api/portal/edits/photo?id=${e.id}&which=prev`, alt: 'התמונה הקודמת', loading: 'lazy' }), el('figcaption', {}, 'הקודמת')) : null,
            el('figure', {}, el('img', { src: `/api/portal/edits/photo?id=${e.id}`, alt: 'התמונה החדשה', loading: 'lazy' }), el('figcaption', {}, 'החדשה'))) : null,
          e.decidedBy ? el('p', { class: 'muted' }, `טופלה על ידי ${e.decidedBy} · ${hebrewDateTime(e.decidedAt)}${e.note ? ` · ${e.note}` : ''}`) : null),
        el('div', { class: 'row-actions' },
          e.status === 'pending' ? button('אישור', () => decide(e.id, 'approve'), { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }) : null,
          e.status === 'pending' ? button('דחייה', async () => { if (await confirmDialog({ title: 'דחיית העריכה', message: 'העריכה לא תישמר בכרטיס. ההורה לא מקבל הודעה על כך.', confirmLabel: 'דחייה', danger: true })) await decide(e.id, 'reject'); }, { variant: 'quiet', size: 'sm' }) : null,
          e.status === 'applied' ? button('שחזור', async () => { if (await confirmDialog({ title: 'שחזור העריכה', message: 'כל פרט יחזור לערך שהיה לפני העריכה, אלא אם שונה שוב מאז.', confirmLabel: 'שחזור' })) await decide(e.id, 'revert'); }, { variant: 'quiet', size: 'sm', iconName: 'history' }) : null))))
        : emptyState('edit', 'אין עריכות להצגה', null),
      more ? el('div', { class: 'row-actions' }, button('עוד', async () => { await fetchPage(false); draw(); }, { variant: 'quiet', busyLabel: 'טוען…' })) : null));
  }
  await fetchPage(true);
  draw();
  return host;
}

// ===== התראות =====
async function notifications() {
  const host = el('div', { class: 'bt-stack' });
  async function draw() {
    const data = await api('GET', '/api/portal/notifications');
    const ov = await load('/api/portal/overview');
    const labels = ov.labels;
    const by = f => data.counts.filter(c => c.frequency === f).reduce((n, c) => n + c.count, 0);
    const tpl = data.whatsapp.template;
    const b = await api('GET', '/api/portal/notifications/batch').catch(() => ({ batch: null }));
    const batch = b.batch;
    const BATCH_STATUS = { waiting: ['מחכה לאישור', 'pill-late'], sending: ['נשלח עכשיו', 'pill-late'], done: ['נשלח', 'pill-present'], cancelled: ['בוטל', 'pill-none'] };
    const batchBox = section('השבוע שהוכן לשליחה', b.requireApproval ? 'הסיכומים של השבוע מוכנים כאן ולא נשלחים עד שמאשרים. אפשר לפתוח כל סיכום לפני האישור.' : 'השבוע שהוכן נשלח לבד (ההגדרה "השבוע שהוכן מחכה לאישור" כבויה).',
      !batch ? el('p', { class: 'muted' }, b.enabled === false ? 'הסיכומים כבויים בהגדרות.' : 'עוד לא הוכן שבוע.') : el('div', { class: 'pt-form' },
        el('div', { class: 'pt-row-title' }, el('strong', {}, batch.period?.text ?? batch.id), pill(...(BATCH_STATUS[batch.status] ?? [batch.status, 'pill-none'])), batch.withMonthly ? pill('כולל הסיכום החודשי', 'pill-present') : null),
        el('p', {}, [`${batch.total} סיכומים`, `${batch.emails} במייל`, batch.whatsapps ? `${batch.whatsapps} בוואטסאפ` : null, batch.studentCopies ? `${batch.studentCopies} עותקים לתלמידים` : null, batch.skipped ? `${batch.skipped} דולגו` : null].filter(Boolean).join(' · ')),
        batch.items?.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table pt-table pt-cards' },
          el('thead', {}, el('tr', {}, ['תלמיד', 'אל', 'ערוץ', ''].map(h => el('th', { scope: 'col' }, h)))),
          el('tbody', {}, batch.items.slice(0, 200).map(x => el('tr', {}, cell('תלמיד', studentLink(x.studentId, x.studentName)), cell('אל', el('bdi', { dir: 'ltr' }, x.viewer)),
            cell('ערוץ', CHANNEL_TEXT[x.channel] ?? labels.channels[x.channel] ?? x.channel), cell('', el('a', { href: `/api/portal/notifications/batch/pdf?id=${x.deliveryId}`, target: '_blank', rel: 'noopener' }, 'לראות את הסיכום'))))))) : null,
        batch.status === 'waiting' ? el('div', { class: 'row-actions' },
          button('אישור ושליחה', async () => {
            if (!(await confirmDialog({ title: 'שליחת הסיכומים של השבוע', confirmLabel: 'לשלוח', message: `${batch.total} סיכומים יישלחו עכשיו, ${ov.settings?.notifications?.ratePerMinute ?? 20} בדקה. אי אפשר להחזיר מייל שנשלח. לשלוח?` }))) return;
            try { const r = await api('POST', '/api/portal/notifications/batch/approve', { id: batch.id }); toast(`אושר: ${r.queued ?? batch.total} סיכומים בדרך`); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { variant: 'primary', busyLabel: 'מאשר…' }),
          button('ביטול השבוע', async () => {
            if (!(await confirmDialog({ title: 'ביטול הסיכומים של השבוע', confirmLabel: 'לבטל', danger: true, message: 'הסיכומים של השבוע הזה לא יישלחו. הסיכום של השבוע הבא יוכן כרגיל.' }))) return;
            try { await api('POST', '/api/portal/notifications/batch/cancel', { id: batch.id }); toast('השבוע בוטל'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { variant: 'quiet' })) : null));
    host.replaceChildren(batchBox,
      section('מי מקבל סיכום נוכחות', null, el('div', { class: 'pt-tiles' }, ['daily', 'weekly', 'monthly'].map(f => el('div', { class: 'pt-tile' }, el('strong', {}, String(by(f))), el('span', {}, labels.frequencies[f]))),
        el('div', { class: 'pt-tile' }, el('strong', {}, String(by('off'))), el('span', {}, 'בחרו בלי התראות'))),
        el('div', { class: 'row-actions' }, button('הרצה עכשיו', async () => { try { const r = await api('POST', '/api/portal/notifications/run', {}); toast(`נשלחו ${r.sent} סיכומים`); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); } },
          { variant: 'quiet', iconName: 'refresh', title: 'שולח עכשיו את מה שהגיע זמנו (אחרת זה קורה לבד פעם בדקה)' }))),
      section('וואטסאפ', 'כשההורה כתב לישיבה בוואטסאפ ביממה האחרונה, הקובץ עצמו נשלח אליו. אחרת וואטסאפ מרשה לשלוח רק תבנית מאושרת: הודעה קצרה עם הנתון המרכזי, והקובץ במייל.',
        el('p', {}, 'החיבור לוואטסאפ: ', pill(data.whatsapp.connected ? 'מחובר' : 'לא מחובר', data.whatsapp.connected ? 'pill-present' : 'pill-none'),
          ' · תבנית הסיכום: ', pill(tpl ? ({ APPROVED: 'מאושרת', PENDING: 'ממתינה לאישור של Meta', REJECTED: 'נדחתה', draft: 'ממתינה לשליחה' }[tpl.status] ?? tpl.status) : 'עוד לא נשלחה לאישור', tpl?.status === 'APPROVED' ? 'pill-present' : tpl ? 'pill-late' : 'pill-none')),
        el('blockquote', { class: 'pt-template' }, data.whatsapp.templateBody),
        !tpl ? el('div', { class: 'row-actions' }, button('שליחת התבנית לאישור של Meta', async () => {
          if (!(await confirmDialog({ title: 'שליחת תבנית לאישור', message: 'התבנית שלמעלה תישלח ל־Meta לאישור (בדרך כלל עד יום). עד שתאושר, הורה שלא כתב בוואטסאפ ביממה האחרונה יקבל את הסיכום רק במייל.', confirmLabel: 'שליחה לאישור' }))) return;
          try { await api('POST', '/api/portal/notifications/template', {}); toast('התבנית נוספה ותישלח לאישור'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
        }, { iconName: 'message' })) : tpl.reason && tpl.status !== 'APPROVED' ? el('p', { class: 'field-hint' }, tpl.reason) : null),
      section('מה נשלח', '200 השליחות האחרונות.', data.deliveries.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table pt-table pt-cards' },
        el('thead', {}, el('tr', {}, ['מתי', 'תלמיד', 'אל', 'ערוץ', 'סוג', 'תקופה', 'מה קרה'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, data.deliveries.map(x => el('tr', {}, cell('מתי', hebrewDateTime(x.at)), cell('תלמיד', studentLink(x.studentId, x.studentName)), cell('אל', el('bdi', { dir: 'ltr' }, x.viewer)),
          cell('ערוץ', CHANNEL_TEXT[x.channel] ?? labels.channels[x.channel] ?? x.channel), cell('סוג', KIND_TEXT[x.kind] ?? x.kind), cell('תקופה', x.period ?? ''), cell('מה קרה', [pill(DELIVERY_TEXT[x.status] ?? x.status, DELIVERY_TONE[x.status] ?? 'pill-none'), x.detail ? el('span', { class: 'muted' }, ` ${x.detail}`) : null]))))))
        : el('p', { class: 'muted' }, 'עוד לא נשלח דבר.')));
  }
  await draw();
  return host;
}

// ===== חסימות =====
async function blocks() {
  const host = el('div', { class: 'bt-stack' });
  async function addDialog(modes) {
    const all = (await api('GET', '/api/portal/students')).students;
    const q = input({ type: 'search', placeholder: 'שם התלמיד' });
    const list = el('div', { class: 'picklist', role: 'listbox', 'aria-label': 'תלמידים' });
    let picked = null;
    const picked$ = el('p', { class: 'field-hint', role: 'status' }, 'לא נבחר תלמיד');
    const drawList = () => { const t = q.value.trim(); list.replaceChildren(...(t.length < 2 ? [] : all.filter(s => s.name.includes(t)).slice(0, 12).map(s => el('button', { type: 'button', class: 'pick-row', onclick: () => { picked = s; picked$.textContent = `נבחר: ${s.name}`; list.replaceChildren(); } }, s.name, s.group ? el('span', { class: 'muted' }, ` · ${s.group}`) : null)))); };
    q.addEventListener('input', drawList);
    const viewer = input({ dir: 'ltr', placeholder: 'name@example.com' });
    const mode = select(Object.entries(modes));
    const note = input({ maxlength: 200 });
    const d = dialog({ title: 'חסימה חדשה', size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } }, field('תלמיד', q), list, picked$,
      field('מה לחסום', mode), field('חשבון אחד בלבד (לא חובה)', viewer, { hint: 'מייל של אחד ההורים או של התלמיד, או הפלאפון של התלמיד. ריק: כל החשבונות של התיק.' }), field('הערה (לצוות בלבד)', note)),
    actions: [button('חסימה', async () => {
      if (!picked) { toast('צריך לבחור תלמיד', { kind: 'error' }); return; }
      try { await api('POST', '/api/portal/blocks', { studentId: picked.id, viewer: viewer.value.trim() || undefined, mode: mode.value, note: note.value }); d.close(); toast('נחסם'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  async function draw() {
    const data = await api('GET', '/api/portal/blocks');
    host.replaceChildren(section('חסימות', 'אפשר לחסום כניסה או עריכת פרטים: לתיק שלם, או לחשבון אחד בתיק. חסימה חלה מיד, גם על מי שכבר מחובר.',
      el('div', { class: 'row-actions' }, button('חסימה חדשה', () => addDialog(data.modes), { iconName: 'plus' }), button('ייבוא מהאזור האישי הישן', () => legacyDialog(draw), { variant: 'quiet', iconName: 'download' })),
      data.blocks.length ? el('ul', { class: 'pt-list' }, data.blocks.map(b => el('li', { class: 'pt-row' }, el('div', { class: 'pt-row-main' },
        el('div', { class: 'pt-row-title' }, b.studentDeleted ? el('span', { class: 'muted' }, `${b.studentName || b.studentId} (נמחק)`) : studentLink(b.studentId, b.studentName), pill(b.modeText, 'pill-absent'), b.viewer ? el('bdi', { class: 'muted', dir: 'ltr' }, b.viewer) : el('span', { class: 'muted' }, 'כל התיק')),
        el('p', { class: 'muted' }, [b.note, b.by ? `על ידי ${b.by}` : null, hebrewDateTime(b.at)].filter(Boolean).join(' · '))),
      el('div', { class: 'row-actions' }, button('שחרור', async () => { try { await api('POST', '/api/portal/blocks', { studentId: b.studentId, viewer: b.viewer ?? undefined, mode: b.mode, blocked: false }); toast('החסימה שוחררה'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { variant: 'quiet', size: 'sm' })))))
        : emptyState('key', 'אין חסימות', null)));
  }
  await draw();
  return host;
}

/**
 * מעבר חד פעמי מהאזור האישי הישן: החסימות, עריכות שנשמרו רק בו (נכנסות כעריכות שממתינות לאישור), תמונות שיש רק בו,
 * ואנשי צוות שאין להם משתמש כאן. כל חלק מיובא בכפתור משלו, ואפשר לחזור על הייבוא בלי כפילויות.
 */
async function legacyDialog(onDone) {
  let r;
  try { r = await api('GET', '/api/portal/legacy'); } catch (e) { toast(e.message, { kind: 'error' }); return; }
  const host = el('div', { class: 'pt-form' });
  const run = (label, path, body, done) => button(label, async () => {
    try { const out = await api('POST', path, body?.() ?? {}); toast(done(out), { duration: 10_000 }); r = await api('GET', '/api/portal/legacy'); draw(); await onDone(); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  }, { variant: 'primary', size: 'sm', busyLabel: 'מייבא…' });
  const part = (title, ...children) => el('section', { class: 'pt-legacy-part' }, el('h3', {}, title), ...children);
  const people = list => el('ul', { class: 'pt-list' }, list.slice(0, 60).map(x => el('li', { class: 'pt-row' }, x)));
  const extra = textarea({ rows: 3, dir: 'ltr', placeholder: 'מזהה תלמיד בכל שורה', 'aria-label': 'משפחות חסומות' });
  function draw() {
    const kept = r.edits.filter(e => e.reviewed), open = r.edits.filter(e => !e.reviewed);
    const logins = kept.filter(e => e.login);
    host.replaceChildren(...[
      !r.found ? el('p', { class: 'muted' }, 'לא נמצאו כאן הטבלאות של האזור האישי הישן.') : null,
      part('חסימות',
        el('p', {}, r.blocks.length ? `${r.blocks.length} חסימות מהאזור האישי הישן עוד לא קיימות כאן.` : 'כל החסימות של האזור האישי הישן כבר קיימות כאן.'),
        r.blocks.length ? people(r.blocks.map(b => el('span', {}, studentLink(b.studentId, b.studentName), ` · ${b.mode === 'access' ? 'כניסה' : 'עריכה'} · `, el('bdi', { dir: 'ltr', class: 'muted' }, b.viewer || 'כל התיק'),
          b.everywhere ? el('span', { class: 'muted' }, ' (הייתה חסומה בכל התיקים)') : null))) : null,
        r.skipped.length ? el('div', {}, el('p', { class: 'pt-flags' }, icon('alert', { size: 15 }), `${r.skipped.length} חסימות לא ייובאו. לבדוק אותן ביד:`),
          people(r.skipped.map(x => el('span', {}, x.studentId ? `תלמיד ${x.studentId}` : '', x.viewer ? el('bdi', { dir: 'ltr' }, ` ${x.viewer}`) : null, ` · ${x.modeText}: ${x.reason}`)))) : null,
        field('משפחות חסומות (לא חובה)', extra, { hint: 'הרשימה של האזור האישי הישן (PORTAL_FAMILY_RESTRICTED_IDS בהגדרות השרת שלו). שם רק ההורים נשארו בחוץ, והתלמיד עצמו נכנס; כך גם כאן: נחסמת הכניסה של המיילים של האב והאם שבכרטיס.' }),
        el('div', { class: 'row-actions' }, run('ייבוא החסימות', '/api/portal/legacy/import-blocks', () => ({ extraIds: extra.value }),
          out => [`נוספו ${out.added} חסימות`, out.unknownIds.length ? `${out.unknownIds.length} מזהים לא נמצאו` : null, out.noParents?.length ? `בלי מייל של הורים בכרטיס: ${out.noParents.join(', ')}` : null].filter(Boolean).join('. ')))),
      part('עריכות שנשמרו רק באזור האישי הישן',
        r.editsImported ? el('p', {}, `העריכות כבר יובאו (${r.editsImported} תלמידים), והן בלשונית "עריכות פרטים".`) : null,
        el('p', {}, r.edits.length ? `${kept.length} עריכות שהצוות השאיר שם בלי לעדכן בדעתא, ו־${open.length} עריכות שאף אחד לא בדק. אף אחת מהן אינה בכרטיס כאן. בייבוא כל עריכה שם נכנסת כעריכה שממתינה לאישור, בשם "האזור האישי הישן", עם מי ערך אותה, מתי וההחלטה שם, ומאשרים כל אחת בנפרד.`
          : 'אין עריכות מהאזור האישי הישן שחסרות בכרטיס.'),
        logins.length ? el('p', { class: 'pt-flags' }, icon('alert', { size: 15 }), `${logins.length} מהן כתובות מייל לכניסה שהצוות אישר שם. עד שיאושרו כאן, ההורים האלה לא ייכנסו.`) : null,
        // task 4.7: who made it there (by the card; the address for whoever may see it), when, and the last decision there
        r.edits.length ? people(r.edits.map(e => el('span', {}, studentLink(e.studentId, e.studentName), ` · ${e.label}: `, el('bdi', { dir: 'auto' }, e.value), e.current ? el('span', { class: 'muted' }, ' (בכרטיס: ', el('bdi', { dir: 'auto' }, String(e.current)), ')') : null,
          e.reviewed ? null : [' ', el('span', { class: 'pill pill-late' }, 'לא נבדקה')],
          e.sameAsStudent ? el('span', { class: 'pt-stale' }, ' · ', icon('alert', { size: 14 }), ' ', e.sameAsStudent) : null,
          el('span', { class: 'muted', style: { display: 'block' } }, `ערך: ${e.actorRoleText ?? 'לא ידוע'}`, e.actor ? [' ', el('bdi', { dir: 'ltr' }, e.actor)] : null, e.atText ? ` · ${e.atText}` : null,
            e.decisionText ? ` · ההחלטה שם: ${e.decisionText}` : null)))) : null,
        r.notCarried.length ? el('p', { class: 'muted' }, 'לא ייובאו, לבדיקה ביד: ', r.notCarried.map(x => `${x.label} (${x.count}: ${x.names.slice(0, 5).join(', ')}${x.count > 5 ? '…' : ''})`).join(' · ')) : null,
        r.edits.length ? el('div', { class: 'row-actions' }, run('ייבוא העריכות לאישור', '/api/portal/legacy/import-edits', null,
          out => [`נוספו ${out.added} עריכות שממתינות לאישור (${out.fields} פרטים)`, out.rejected.length ? `${out.rejected.length} פרטים לא תקינים לא יובאו` : null].filter(Boolean).join('. '))) : null),
      part('תמונות',
        el('p', {}, r.photos.missing ? `ל־${r.photos.missing} תלמידים יש תמונה רק באזור האישי הישן: ${r.photos.names.join(', ')}${r.photos.missing > r.photos.names.length ? '…' : ''}. הייבוא שם אותה כתמונת התלמיד, רק למי שאין לו תמונה כאן.`
          : 'אין תמונות מהאזור האישי הישן שחסרות כאן.'),
        r.photos.missing ? el('div', { class: 'row-actions' }, run('ייבוא התמונות', '/api/portal/legacy/import-photos', null,
          out => [`נוספו ${out.added} תמונות`, out.skipped.length ? `${out.skipped.length} קבצים לא יובאו (לא תמונה תקינה, או גדולים מדי)` : null].filter(Boolean).join('. '))) : null),
      r.staff.length ? part('אנשי צוות', el('p', { class: 'pt-flags' }, icon('alert', { size: 15 }), `ל־${r.staff.length} חשבונות צוות של האזור האישי הישן אין משתמש פעיל כאן, ולכן הם לא ייכנסו: `),
        people(r.staff.map(x => el('bdi', { dir: 'ltr' }, x)))) : null,
      el('p', { class: 'field-hint' }, 'מה שלא עובר: יומן הפעילות של האזור האישי הישן (ולכן "נכנס לאחרונה" מתחיל ריק לכל משפחה), והחיבורים הקיימים (כולם ייכנסו מחדש). המסמכים נשארים.')].filter(Boolean));
  }
  draw();
  const d = dialog({ title: 'ייבוא מהאזור האישי הישן', size: 'md', body: host, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
}

// ===== יומן =====
async function log() {
  const host = el('div', { class: 'bt-stack' });
  const rowsHost = el('tbody');
  const more = el('div', { class: 'row-actions' });
  let last = null;
  const filters = { action: param('action') ?? '', student: param('student') ?? '', viewer: param('viewer') ?? '' };
  async function page(reset) {
    if (reset) { rowsHost.replaceChildren(); last = null; }
    const q = new URLSearchParams(Object.entries({ ...filters, before: last ?? '' }).filter(([, v]) => v));
    const data = await api('GET', `/api/portal/activity?${q}`);
    for (const r of data.rows) {
      rowsHost.append(el('tr', {}, cell('מתי', hebrewDateTime(r.at)), cell('מי', [el('bdi', { dir: 'ltr' }, r.viewer), el('span', { class: 'muted' }, ` · ${r.roleText}`)]),
        cell('תלמיד', studentLink(r.studentId, r.studentName)), cell('מה קרה', r.text ?? r.actionText, { class: 'pt-detail' })));
      last = r.id;
    }
    more.replaceChildren(...(data.more ? [button('טען עוד', () => page(false), { variant: 'quiet' })] : []));
    if (reset && !data.rows.length) rowsHost.append(el('tr', {}, el('td', { colspan: 4, class: 'muted' }, 'אין רשומות.')));
    return data;
  }
  let data;
  try { data = await page(true); } catch (e) { filters.viewer = ''; setParams({ viewer: null }); toast(e.message, { kind: 'error' }); data = await page(true); }
  const action = select([['', 'כל הפעולות'], ...Object.entries(data.actions)], { value: filters.action });
  action.addEventListener('change', () => { filters.action = action.value; setParams({ action: action.value }); page(true); });
  const viewer = input({ type: 'search', placeholder: 'חלק ממייל או מטלפון', dir: 'ltr', value: filters.viewer });
  viewer.addEventListener('change', () => { filters.viewer = viewer.value.trim(); setParams({ viewer: filters.viewer }); page(true).catch(e => toast(e.message, { kind: 'error' })); });
  host.append(section('יומן הפעילות של האזור האישי', 'כניסות, פתיחת תיקים, מסמכים, עריכות, וניסיונות כניסה שנדחו.',
    el('div', { class: 'pt-grid' }, field('פעולה', action), field('מי', viewer, { hint: 'אפשר חלק מכתובת, למשל levi' }), filters.student ? el('div', { class: 'field' }, el('label', {}, 'תלמיד'), el('a', { class: 'btn btn-quiet', href: href('/portal/log') }, 'ניקוי הסינון לפי תלמיד')) : null),
    el('div', { class: 'table-wrap' }, el('table', { class: 'table pt-table pt-cards' }, el('thead', {}, el('tr', {}, ['מתי', 'מי', 'תלמיד', 'מה קרה'].map(h => el('th', { scope: 'col' }, h)))), rowsHost)), more));
  return host;
}

export { phoneLink };
