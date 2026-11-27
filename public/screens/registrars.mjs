// רושמים: כמה רשם כל רושם בחודש (לחישוב השכר), החתימות של כל יום, והגדרות הצהרת הרושם.
// פתוח למי שיש לו ההרשאה "הצהרת הרושם" (ברירת מחדל: אדמין, מנהל ומשגיח).
import { el, api, load, icon, button, field, select, textarea, input, tabs, toast, dialog, confirmDialog, emptyState, pageHeader, hebrewDatePicker, hebrewDate, hebrewDateTime, todayIso, addDays, hebrewMonth } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { go, param, setParams } from '../nav.mjs';
import { exportTable } from '../export.mjs';

const TABS = [['stats', 'ספירת רישומים'], ['people', 'הרושמים וקודי הרושם'], ['signatures', 'חתימות'], ['texts', 'רשימות בהודעה'], ['settings', 'הגדרות ההצהרה'], ['groups', 'הגדרות לקבוצות']];
const tabsFor = () => TABS.filter(t => (t[0] !== 'people' || ctx.can('users.create') || ctx.can('users.manage')) && (t[0] !== 'groups' || ctx.can('groups.settings') || ctx.can('settings.manage')) && (t[0] !== 'texts' || ctx.feature('attendance_text')));
// body.append is the DOM's own: a null child would be written as the word "null"
const appendAll = (body, ...nodes) => body.append(...nodes.filter(n => n != null && n !== false));
const MODES = [['required', 'חובה: סדר בלי הצהרה לא נספר'], ['optional', 'אפשר: הכפתור מוצג, והספירה לא תלויה בו'], ['off', 'כבוי: בלי הצהרה']];

export function render() {
  return screen('רושמים', async () => {
    const tab = tabsFor().some(t => t[0] === param('tab')) ? param('tab') : 'stats';
    const body = el('div', { style: { display: 'grid', gap: '16px' } });
    await ({ stats, signatures, settings, groups: groupSettings, people: async b => (await import('./admin.mjs')).users(b, { again: () => render(), onlyRole: 'registrar' }), texts: async b => (await import('./attendance-texts.mjs')).textsTab(b) }[tab])(body);   // texts: round 10, attendance lists by SMS / WhatsApp
    return el('div', { class: 'page' }, pageHeader('רושמים', { subtitle: 'ספירת הרישומים של כל רושם, הוספת רושמים וקוד הרושם שלהם, החתימות על "סיימתי לרשום", והגדרות ההצהרה.' }),
      tabs(tabsFor(), tab, key => go('/registrars', { tab: key })), body);
  });
}

async function stats(body) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(param('month') ?? '') ? param('month') : todayIso();
  const month = hebrewMonth(day);
  const [from, to] = [month.days[0], month.days.at(-1)];
  const data = await load(`/api/registrars/stats?from=${from}&to=${to}`);
  const head = el('div', { class: 'toolbar' },
    button('', () => go('/registrars', { tab: 'stats', month: month.prev }), { iconName: 'chevronRight', ariaLabel: 'החודש הקודם', title: 'החודש הקודם', variant: 'quiet' }),
    el('strong', { style: { fontSize: '1.15rem' } }, `חודש ${month.title}`),
    button('', () => go('/registrars', { tab: 'stats', month: month.next }), { iconName: 'chevronLeft', ariaLabel: 'החודש הבא', title: 'החודש הבא', variant: 'quiet' }),
    el('span', { class: 'muted' }, `${hebrewDate(from, { style: 'short' })} עד ${hebrewDate(to, { style: 'short' })}`),
    data.registrars.length && ctx.can('export') ? button('ייצוא לקובץ', () => exportTable(`רישומים לפי רושם - ${month.title}.xlsx`, {
      // round 23: the marks count for every registrar of a counted seder and group, the seder itself for one of them only, as on the screen
      sheetName: 'רושמים', columns: [{ header: 'רושם', width: 24 }, { header: 'תאריך', width: 16 }, { header: 'סדר', width: 18 }, { header: 'קבוצה', width: 16 }, { header: 'רישומים', type: 'number', width: 10 }, { header: 'הצהרה', width: 14 }, { header: 'הרישומים נספרו', width: 10 }, { header: 'הסדר נספר לו', width: 12 }, { header: 'חשבון', width: 18 }, { header: 'הערה', width: 30 }],
      // ("כן" only on the line the seder counted for him, so counting the "כן" gives "סדרים"; two groups of one seder: the first of them)
      rows: data.registrars.flatMap(p => p.rows.flatMap(r => { let given = false; return r.groups.map(g => {
        const to = !g.counted ? '' : g.credited && !given ? (given = true, 'כן') : 'לא';
        return [p.name, hebrewDate(r.date, { style: 'short' }), r.seder, g.group ?? '', g.marks, g.waived ? 'אושר בדיעבד' : g.declared ? 'כן' : 'לא', g.counted ? 'כן' : 'לא', to, r.account ?? '', r.note ?? ''];
      }); })) }), { iconName: 'download', size: 'sm' }) : null,
    ctx.can('settings.manage') ? button(data.pay?.rate > 0 ? `תעריף: ${data.pay.currency}${data.pay.rate} ל${data.pay.unit === 'mark' ? 'רישום' : 'סדר'}` : 'תעריף לשכר', () => payDialog(data.pay), { iconName: 'edit', size: 'sm', variant: 'quiet' }) : null);
  if (!data.registrars.length) { body.append(head, el('div', { class: 'card' }, emptyState('checkCircle', 'אין רישומים בחודש הזה', 'רישומים שיובאו מדעתא אינם נספרים כאן. הספירה מתחילה מהיום שבו רושמים במערכת הזו.'))); return; }
  // round 22: the details show each group of a seder (the declaration and the approval afterwards are per group, as in the
  // attendance table), and a mashgiach, a manager or the admin approves afterwards right here, one row or several at once
  const pill = g => g.waived ? el('span', { class: 'pill pill-present' }, 'אושר בדיעבד') : g.declared ? el('span', { class: 'pill pill-present' }, 'נחתמה')
    : el('span', { class: `pill ${g.counted ? 'pill-none' : 'pill-absent'}` }, g.counted ? 'בלי הצהרה' : 'בלי הצהרה: לא נספר');
  // round 23: a seder and group counts once; when it counted for another registrar, the details say for whom
  const statePill = g => (g.counted && !g.credited && g.creditTo ? el('span', { style: { display: 'inline-flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } },
    pill(g), el('span', { class: 'muted', style: { fontSize: '.85rem' } }, `הסדר נספר ל${g.creditTo}`)) : pill(g));
  const refresh = () => go('/registrars', { tab: 'stats', month: param('month'), open: param('open') }, { replace: true });
  const approve = (list, after) => {
    const unique = [...new Map(list.map(x => [`${x.r.sederId}|${x.r.date}|${x.g.groupId}`, x])).values()];
    const note = input({ maxlength: 300, placeholder: 'למשל: הרושם שכח לחתום' });
    const marks = unique.reduce((n, x) => n + x.g.marks, 0);
    const d = dialog({ title: 'אישור בדיעבד', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { style: { margin: 0 } }, unique.length === 1 ? `${unique[0].r.seder} · ${unique[0].g.group ?? ''} · ${hebrewDate(unique[0].r.date)}.` : `${unique.length} סדרים (${marks} רישומים של הרושם הזה).`),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'האישור חל על כל הקבוצה בסדר ובתאריך האלה, לכל הרושמים שרשמו בה, וגם בטבלת הנוכחות. אפשר לבטל אותו כאן או בלשונית "חתימות".'),
      field('הערה (לא חובה)', note)),
      actions: [button('אישור', async () => {
        try {
          for (const x of unique) await api('POST', '/api/declaration/waive', { sederId: x.r.sederId, date: x.r.date, groupId: x.g.groupId, note: note.value });
          d.close(); after?.(); toast(unique.length === 1 ? 'הרישום אושר בדיעבד ונספר' : `${unique.length} סדרים אושרו בדיעבד ונספרו`); refresh();
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  };
  const undo = async (x, after) => {
    try { await api('POST', '/api/declaration/waive', { sederId: x.r.sederId, date: x.r.date, groupId: x.g.groupId, undo: true }); after?.(); toast('האישור בדיעבד בוטל'); refresh(); }
    catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const details = p => {
    const items = p.rows.flatMap(r => r.groups.map(g => ({ r, g })));
    const open = items.filter(x => !x.g.counted);
    const picks = new Map();
    let dlg = null;
    const close = () => dlg?.close();
    const pick = x => { const c = el('input', { type: 'checkbox', 'aria-label': `בחירת ${x.r.seder} ${x.g.group ?? ''}` }); picks.set(c, x); return c; };
    const all = data.canApprove && open.length > 1 ? el('input', { type: 'checkbox', 'aria-label': 'בחר הכל', onchange: e => picks.forEach((x, c) => { c.checked = e.target.checked; }) }) : null;
    const chosen = () => [...picks].filter(([c]) => c.checked).map(([, x]) => x);
    dlg = dialog({ title: p.name, size: 'lg', body: el('div', { style: { display: 'grid', gap: '10px' } },
      data.canApprove && open.length ? el('div', { class: 'toolbar' },
        all ? el('label', { class: 'check' }, all, 'בחר הכל') : null,
        button(open.length > 1 ? 'אישור בדיעבד למסומנים' : 'אישור בדיעבד', () => { const list = open.length > 1 ? chosen() : open; if (!list.length) { toast('צריך לסמן לפחות שורה אחת'); return; } approve(list, close); }, { size: 'sm', variant: 'primary', iconName: 'check' }),
        el('span', { class: 'muted' }, `${open.length} שורות לא נספרו`)) : null,
      el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, [...(data.canApprove && open.length > 1 ? [''] : []), 'תאריך', 'סדר', 'קבוצה', 'רישומים', 'הצהרה', 'חשבון', 'הערה', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, items.map(x => el('tr', {},
          data.canApprove && open.length > 1 ? el('td', {}, x.g.counted ? null : pick(x)) : null,
          el('td', { style: { whiteSpace: 'nowrap' } }, hebrewDate(x.r.date, { style: 'short', weekday: true })), el('td', {}, x.r.seder), el('td', {}, x.g.group ?? ''), el('td', { class: 'num' }, String(x.g.marks)),
          el('td', {}, statePill(x.g)), el('td', {}, x.r.account ?? ''), el('td', { class: 'note-cell' }, x.r.note ?? ''),
          el('td', {}, !data.canApprove ? null : !x.g.counted ? button('אישור בדיעבד', () => approve([x], close), { size: 'sm', variant: 'quiet', iconName: 'check' })
            : x.g.waived ? button('ביטול האישור', () => undo(x, close), { size: 'sm', variant: 'quiet' }) : null))))))) });
  };
  body.append(head,
    el('div', { class: 'card', style: { display: 'flex', gap: '32px', flexWrap: 'wrap', padding: '16px 20px' } },
      el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'רישומים שנספרו'), el('span', { class: 'stat-value num' }, data.total.marks.toLocaleString('he-IL'))),
      el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'סדרים'), el('span', { class: 'stat-value num' }, String(data.total.sedarim))),
      data.total.pay != null ? el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'שכר לחודש (לפי התעריף)'), el('span', { class: 'stat-value num' }, `${data.pay.currency}${data.total.pay.toLocaleString('he-IL')}`)) : null,
      data.total.unsignedMarks ? el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'בלי הצהרה (לא נספרו)'), el('span', { class: 'stat-value num', style: { color: 'var(--absent)' } }, `${data.total.unsignedSedarim ? `${data.total.unsignedSedarim} סדרים · ` : ''}${data.total.unsignedMarks} רישומים`)) : null),
    el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['רושם', 'סדרים', 'רישומים', 'בלי הצהרה', ...(data.total.pay != null ? ['שכר'] : []), ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, data.registrars.map(p => el('tr', {}, el('th', { scope: 'row' }, p.name), el('td', { class: 'num' }, String(p.sedarim)), el('td', { class: 'num' }, el('strong', {}, p.marks.toLocaleString('he-IL'))),
        el('td', { class: 'num' }, p.unsignedMarks ? `${p.unsignedSedarim ? `${p.unsignedSedarim} סדרים · ` : ''}${p.unsignedMarks} רישומים` : '—'),
        data.total.pay != null ? el('td', { class: 'num' }, p.pay != null ? `${data.pay.currency}${p.pay.toLocaleString('he-IL')}` : '—') : null,
        el('td', {}, button('פירוט', () => details(p), { variant: 'quiet', size: 'sm' })))))))),
    // body.append is the DOM's own: a null would be written as the word "null"
    ...(data.staff?.length ? [el('p', { class: 'field-hint', style: { margin: 0 } }, `רישומים של צוות (לא דורשים הצהרה ולא נכללים בשכר): ${data.staff.map(x => `${x.name} ${x.sedarim} סדרים · ${x.marks} רישומים`).join(' · ')}`)] : []),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'רישום = תלמיד שהרושם סימן כנוכח או כאיחור, פעם אחת לכל סדר. השם הוא השם שהרושם בחר בהצהרה; בלי הצהרה מוצג שם החשבון.',
      ' רישום נספר כשנחתמה הצהרה על הקבוצה באותו סדר, כשאושר בדיעבד, או כשלא נדרשת הצהרה בקבוצה ובתאריך האלה. אישור בדיעבד: בכפתור "פירוט".',
      ' כל סדר וקבוצה נספרים בעמודת "סדרים" פעם אחת, לרושם אחד: לחותם (חתמו שניים: למי שרשם יותר), ובלי חתימה למי שרשם הכי הרבה.',
      ' סדר שלא הגיע לסף של "התקיים רישום" ואושר בדיעבד נספר כאן לשכר, ובטבלת הנוכחות הוא לא נכלל.'));
}

/** התעריף לשכר הרושמים: לכל סדר שנספר, או לכל רישום. השם שבהצהרה הוא מי שמקבל. */
function payDialog(pay = {}) {
  const rate = input({ type: 'number', min: 0, max: 1000, step: '0.25', value: pay.rate ?? 0, dir: 'ltr', style: { width: '120px' } });
  const unit = select([['seder', 'לכל סדר שנספר'], ['mark', 'לכל רישום (תלמיד)']], pay.unit ?? 'seder');
  const currency = select([['$', 'דולר ($)'], ['₪', 'שקל (₪)']], pay.currency ?? '$');
  const error = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'תעריף לשכר הרושמים', size: 'sm', body: el('div', { class: 'form-stack' },
    field('סכום', rate), field('עבור', unit), field('מטבע', currency),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'השכר מחושב לפי השם שהרושם בחר בהצהרה. סדר בלי הצהרה (כשהיא חובה) לא נכלל. 0 = בלי חישוב שכר.'), error),
    actions: [button('שמירה', async () => {
      try { await api('POST', '/api/registrars/pay', { rate: Number(rate.value), unit: unit.value, currency: currency.value }); d.close(); toast('התעריף נשמר'); go('/registrars', { tab: 'stats', month: param('month') }); }
      catch (e) { error.textContent = e.message; }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

const viewSwitch = all => el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' },
  el('button', { type: 'button', 'aria-pressed': String(!all), onclick: () => go('/registrars', { tab: 'signatures' }) }, 'יום אחד'),
  el('button', { type: 'button', 'aria-pressed': String(all), onclick: () => go('/registrars', { tab: 'signatures', view: 'all' }) }, 'הכל'));

/** כל החתימות, האישורים בדיעבד והחוסרים בתקופה, בטבלה אחת (ממוינת בלחיצה על כותרת) */
/** החתימה עצמה, נטענת בלחיצה (בתקופה ארוכה יש הרבה חתימות, ולכן הן לא נטענות מראש) */
function signatureCell(r) {
  const host = el('span', {});
  const b = button('הצגה', async () => {
    try {
      const d = await api('GET', `/api/declarations/signature?id=${r.id}`);
      host.replaceChildren(el('img', { class: 'sign-img', src: d.signature, alt: `החתימה של ${d.registrar}`, title: d.statement }));
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'quiet', size: 'sm', iconName: 'edit' });
  b.classList.add('sign-show');
  host.append(b);
  return host;
}

async function signaturesAll(body) {
  const ok = v => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '');
  const to = ok(param('to')) ? param('to') : todayIso();
  const from = ok(param('from')) ? param('from') : addDays(to, -30);
  const fromPick = hebrewDatePicker({ label: 'מתאריך', value: from, onChange: v => go('/registrars', { tab: 'signatures', view: 'all', from: v, to }) });
  const toPick = hebrewDatePicker({ label: 'עד תאריך', value: to, onChange: v => go('/registrars', { tab: 'signatures', view: 'all', from, to: v }) });
  const data = await load(`/api/declarations?from=${from}&to=${to}`);
  const rows = [
    ...data.missing.map(m => ({ kind: 'missing', ...m })),
    ...data.waivers.map(w => ({ kind: 'waiver', ...w })),
    ...data.declarations.map(d => ({ kind: d.valid === false ? 'void' : 'signed', ...d })),
  ].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  // round 23: a signature that does not count (src/declaration-rule.mjs) is listed as such, with no explanation on the screen
  const KIND = { signed: ['נחתם', 'pill-present'], void: ['חתימה שלא נספרת', 'pill-none'], waiver: ['אושר בדיעבד', 'pill-late'], missing: ['חסרה הצהרה', 'pill-absent'] };
  const showAll = () => body.querySelectorAll('.sign-show').forEach(b => b.click());
  body.append(el('div', { class: 'toolbar' }, viewSwitch(true), fromPick, el('span', {}, 'עד'), toPick,
      data.declarations.length ? button('הצגת כל החתימות', showAll, { variant: 'quiet', iconName: 'edit' }) : null,
      button('ייצוא', () => exportTable(`חתימות ${from} עד ${to}`, { sheetName: 'חתימות', columns: ['תאריך', 'סדר', 'קבוצה', 'מצב', 'רושם / מאשר', 'זמן', 'רישומים', 'הערה'].map(header => ({ header, width: 18 })),
        rows: rows.map(r => [r.dateHebrew, r.seder, r.group ?? '', KIND[r.kind][0], r.registrar ?? r.by ?? r.users ?? '', r.signedAt ? hebrewDateTime(r.signedAt) : r.at ? hebrewDateTime(r.at) : '', r.marks ?? '', r.note ?? '']) }), { iconName: 'download', variant: 'quiet' })),
    rows.length ? el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['תאריך', 'סדר', 'קבוצה', 'מצב', 'רושם / מאשר', 'זמן', 'רישומים', 'הערה', 'חתימה'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, rows.map(r => el('tr', {},
        el('td', { 'data-sort': r.date }, el('a', { href: `/registrars?tab=signatures&date=${r.date}` }, r.dateHebrew)), el('td', {}, r.seder), el('td', {}, r.group ?? ''),
        el('td', {}, el('span', { class: `pill ${KIND[r.kind][1]}` }, KIND[r.kind][0])),
        el('th', { scope: 'row' }, r.registrar ?? r.by ?? r.users ?? ''),
        el('td', { 'data-sort': r.signedAt ?? r.at ?? '' }, r.signedAt ? hebrewDateTime(r.signedAt) : r.at ? hebrewDateTime(r.at) : ''),
        el('td', { class: 'num' }, r.marks != null ? String(r.marks) : ''), el('td', { class: 'note-cell' }, r.note ?? ''), el('td', {}, (r.kind === 'signed' || r.kind === 'void') && r.id ? signatureCell(r) : '')))))))
      : el('div', { class: 'card' }, emptyState('file', 'אין חתימות בתקופה הזו', null)));
}

async function signatures(body) {
  if (param('view') === 'all') return signaturesAll(body);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(param('date') ?? '') ? param('date') : todayIso();
  const picker = hebrewDatePicker({ label: 'תאריך', value: date, onChange: iso => go('/registrars', { tab: 'signatures', date: iso }) });
  const data = await load(`/api/declarations?date=${date}`);
  appendAll(body, el('div', { class: 'toolbar' }, viewSwitch(false), button('', () => go('/registrars', { tab: 'signatures', date: addDays(date, -1) }), { iconName: 'chevronRight', ariaLabel: 'היום הקודם', variant: 'quiet' }), picker,
    button('', () => go('/registrars', { tab: 'signatures', date: addDays(date, 1) }), { iconName: 'chevronLeft', ariaLabel: 'היום הבא', variant: 'quiet' })),
    // סדרים שרושם רשם בהם ולא חתם: לא נספרים עד שמישהו חותם, או עד שמשגיח / מנהל מאשר אותם בדיעבד
    data.missing?.length ? el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('h3', { class: 'mini-title', style: { margin: 0 } }, icon('alert', { size: 18 }), `חסרה הצהרה (${data.missing.length})`),
      el('p', { class: 'muted', style: { margin: 0 } }, 'הרישום בסדרים האלה מוצג ואינו נספר. אישור בדיעבד מחשיב אותו כרישום עם הצהרה.'),
      el('ul', { class: 'plain-list' }, data.missing.map(m => el('li', { class: 'inline-row', style: { alignItems: 'center', flexWrap: 'wrap', gap: '8px' } },
        el('strong', {}, `${m.seder} · ${m.group ?? ''}`), el('span', { class: 'muted' }, `${m.marks} נרשמו · ${m.users ?? ''}`),
        button('אישור בדיעבד', () => {
          const note = input({ maxlength: 300, placeholder: 'למשל: הרושם שכח לחתום' });
          const d = dialog({ title: 'אישור בדיעבד', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
            el('p', { style: { margin: 0 } }, `${m.seder} · ${m.group ?? ''} · ${hebrewDate(date)}: ${m.marks} נרשמו. הרישום ייחשב כרישום עם הצהרה.`), field('הערה (לא חובה)', note)),
            actions: [button('אישור', async () => {
              try { await api('POST', '/api/declaration/waive', { sederId: m.sederId, date, groupId: m.groupId, note: note.value }); d.close(); toast('הרישום אושר בדיעבד ונספר'); go('/registrars', { tab: 'signatures', date }, { replace: true }); }
              catch (err) { toast(err.message, { kind: 'error' }); }
            }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
        }, { size: 'sm', variant: 'primary', iconName: 'check' })))))) : null,
    data.waivers?.length ? el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '8px' } },
      el('h3', { class: 'mini-title', style: { margin: 0 } }, 'אושרו בדיעבד'),
      el('ul', { class: 'plain-list' }, data.waivers.map(w => el('li', { class: 'inline-row', style: { alignItems: 'center', flexWrap: 'wrap', gap: '8px' } },
        el('strong', {}, `${w.seder} · ${w.group ?? ''}`), el('span', { class: 'muted' }, [w.by, hebrewDateTime(w.at), w.note].filter(Boolean).join(' · ')),
        button('ביטול האישור', async () => {
          try { await api('POST', '/api/declaration/waive', { sederId: w.sederId, date, groupId: w.groupId, undo: true }); toast('האישור בדיעבד בוטל'); go('/registrars', { tab: 'signatures', date }, { replace: true }); }
          catch (err) { toast(err.message, { kind: 'error' }); }
        }, { size: 'sm', variant: 'quiet' })))))) : null,
    data.declarations.length ? el('div', { class: 'card' }, el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['סדר', 'קבוצה', 'רושם', 'נחתם', 'רישומים עד החתימה', 'חתימה', 'חשבון ומכשיר', 'הערה'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, data.declarations.map(d => el('tr', {}, el('td', {}, d.seder), el('td', {}, d.group ?? 'כל הקבוצות'),
        el('th', { scope: 'row' }, d.registrar, d.valid === false ? el('span', { class: 'pill pill-none', style: { marginInlineStart: '6px' } }, 'לא נספרת') : ''), el('td', {}, hebrewDateTime(d.signedAt)), el('td', { class: 'num' }, String(d.marks)),
        el('td', {}, el('img', { class: 'sign-img', src: d.signature, alt: `החתימה של ${d.registrar}`, title: d.statement })), el('td', { class: 'muted' }, [d.user, d.device].filter(Boolean).join(' · ')), el('td', { class: 'note-cell' }, d.note ?? '')))))))
      : el('div', { class: 'card' }, emptyState('file', 'אין חתימות ביום הזה', null)));
}

async function settings(body) {
  const s = await api('GET', '/api/declaration/settings');
  if (!s.canManage) { body.append(el('div', { class: 'card' }, emptyState('lock', 'אין הרשאה לשנות את ההגדרות', null))); return; }
  // round 22: the yeshiva-wide declaration settings are for a manager or the admin; a mashgiach sets his groups' threshold in "הגדרות לקבוצות"
  if (!s.canGlobal) { body.append(el('div', { class: 'card' }, emptyState('lock', 'את ההגדרות הכלליות של ההצהרה משנים מנהל או אדמין',
    el('span', {}, 'את חובת ההצהרה והסף של הקבוצות שלך קובעים ', el('a', { href: '/registrars?tab=groups' }, 'בלשונית "הגדרות לקבוצות"'), '.')))); return; }
  const mode = select(MODES, { value: s.mode });
  const text = textarea({ rows: 5, maxlength: 1200, value: s.text });
  const from = hebrewDatePicker({ label: 'נספר רק עם הצהרה החל מ־', allowEmpty: true, value: s.from });
  const backDays = select([['0', 'רק באותו יום (ברירת מחדל)'], ['1', 'עד יום אחד אחורה'], ['2', 'עד יומיים אחורה'], ['3', 'עד שלושה ימים אחורה'], ['7', 'עד שבוע אחורה']], { value: String(s.backDays ?? 0) });
  // סף ההצהרה לכל קבוצת רישום: ריק = כמו הסף של "התקיים רישום" של הקבוצה
  let names = [...s.names];
  const list = el('div', { class: 'chips' });
  const add = input({ maxlength: 60, placeholder: 'שם נוסף', 'aria-label': 'שם רושם נוסף' });
  const drawNames = () => list.replaceChildren(...names.map(n => el('span', { class: 'pill' }, n, el('button', { type: 'button', class: 'pill-x', 'aria-label': `הסרת ${n}`, onclick: () => { names = names.filter(x => x !== n); drawNames(); } }, icon('x', { size: 14 })))));
  const addName = () => { const n = add.value.replace(/\s+/g, ' ').trim(); if (n.length >= 2 && !names.includes(n)) { names.push(n); drawNames(); } add.value = ''; add.focus(); };
  add.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addName(); } });
  let namesBox = null;
  const nameEditable = el('input', { type: 'checkbox', checked: s.nameEditable === true, onchange: () => { if (namesBox) namesBox.hidden = !nameEditable.checked; } });
  drawNames();
  body.append(el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '14px' } },
    field('הצהרת הרושם', mode, { hint: 'במצב "חובה" מופיעה לרושם תזכורת, והכפתור "סיימתי לרשום" נפתח מהרגע שהרישום הגיע לסף' + (s.threshold ? ` (${s.threshold} נרשמים).` : '.') }),
    field('נספר רק עם הצהרה החל מ־', from, { hint: 'סדרים לפני התאריך הזה נספרים גם בלי הצהרה (למשל רישומים שיובאו מדעתא). בלי תאריך: ההצהרות נאספות, והספירה עדיין לא תלויה בהן.' }),
    field('השלמת הצהרה על סדרים קודמים', backDays, { hint: 'אחרי זה, רק משגיח, מנהל או אדמין יכולים לאשר בדיעבד סדר שלא נחתם (בלשונית "חתימות").' }),
    (s.groups ?? []).length ? el('div', { style: { display: 'grid', gap: '8px' } }, el('span', { class: 'field-label' }, 'סף ההצהרה לכל קבוצת רישום'),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'סף אחר לקבוצה מסוימת, וחובת הצהרה לקבוצה: ', el('a', { href: '/registrars?tab=groups' }, 'בלשונית "הגדרות לקבוצות"'), '.'),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'כמה נוכחים מהקבוצה צריך לפני שהרושם יכול להצהיר עליה. ריק: כמו הסף של "התקיים רישום" של הקבוצה. כל הצהרה חלה על קבוצה אחת, והרושם בוחר אותה (ברירת המחדל: הקבוצה שרשם בה).')) : null,
    field('נוסח ההצהרה', text),
    el('label', { class: 'check' }, nameEditable, 'הרושם יכול לשנות את השם בהצהרה (בחירה מרשימה או הקלדה)'),
    el('p', { class: 'field-hint', style: { margin: '-8px 0 0' } }, 'כבוי (ברירת המחדל): לכל רושם יש חשבון וקוד משלו, וההצהרה נחתמת תמיד בשם של החשבון שלו.'),
    namesBox = el('div', { style: { display: 'grid', gap: '8px' }, hidden: !s.nameEditable }, el('span', { class: 'field-label' }, 'שמות הרושמים לבחירה'), list,
      el('div', { class: 'toolbar' }, add, button('הוספה', addName, { size: 'sm', iconName: 'plus' })),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'שם שרושם מקליד בעצמו בזמן החתימה מתווסף לרשימה לבד.')),
    el('div', { class: 'form-actions' }, button('שמירה', async () => {
      try { await api('POST', '/api/declaration/settings', { mode: mode.value, text: text.value, names, from: from.value || null, backDays: Number(backDays.value), nameEditable: nameEditable.checked,
      }); toast('ההגדרות נשמרו'); setParams({ tab: 'settings' }); }
      catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' })))));
}

// ===== הגדרות לכל קבוצת רישום =====
// משגיח / רב כיתה קובע לקבוצות שלו; אדמין ומנהל לכל הקבוצות. ריק = כמו ההגדרה הכללית.
async function groupSettings(body) {
  let data;
  try { data = await api('GET', '/api/group-settings'); }
  catch (err) { body.append(el('div', { class: 'card' }, emptyState('lock', 'אין קבוצות שמוגדרות לך', 'כדי לקבוע הגדרות לקבוצה, האדמין צריך לסמן אותה כ"הקבוצות שלך" במסך המשתמשים.'))); return; }
  const g0 = data.general;
  const lateText = m => (m == null ? '' : m < 0 ? 'אף פעם' : `${m} דק׳`);
  const windowText = w => (w?.mode === 'from_start' ? `${w.minutes} דק׳ מתחילת הסדר` : `${w?.minutes ?? 10} דק׳ אחרי סוף הסדר`);
  if (ctx.can('settings.manage')) body.append(el('div', { class: 'notice' }, icon('info'), el('div', {}, 'כאן ההגדרות לכל קבוצה בנפרד. ההגדרות שחלות על כל המערכת (ברירות המחדל) נמצאות ב',
    el('a', { href: '/admin/registration' }, 'ניהול ← הגדרות רישום כלליות'), '.')));
  body.append(el('p', { class: 'muted', style: { margin: 0 } }, data.all ? 'אפשר לקבוע לכל קבוצה הגדרות משלה. שדה ריק = כמו ההגדרה הכללית.' : 'אלה הקבוצות שלך. ההגדרות כאן חלות רק עליהן. שדה ריק = כמו ההגדרה הכללית.'));
  // round 22: whoever manages the settings creates a group, renames it, and marks it a test group
  if (data.canCreate) body.append(el('div', { class: 'toolbar' }, button('קבוצת רישום חדשה', () => groupDialog(null), { variant: 'primary', iconName: 'plus' })));
  if (!data.groups.length) body.append(el('div', { class: 'card' }, emptyState('users', 'אין עדיין קבוצות רישום', data.canCreate ? 'אפשר ליצור קבוצה בכפתור "קבוצת רישום חדשה".' : '')));
  for (const g of data.groups) {
    const decl = select([['', `כמו ההגדרה הכללית (${g0.declaration === 'required' ? 'חובה' : g0.declaration === 'optional' ? 'אפשר' : 'כבוי'})`], ['required', 'חובה'], ['off', 'לא נדרשת']],
      { value: g.declarationRequired === true ? 'required' : g.declarationRequired === false ? 'off' : '' });
    const declTh = input({ type: 'number', min: 0, max: 500, inputmode: 'numeric', value: g.declarationThreshold ?? '', placeholder: 'כמו "התקיים רישום"' });
    const lateMode = select([['', `לפי הסדר (ברירת מחדל ${lateText(g0.lateAfterMinutes)})`], ['minutes', 'אחרי מספר דקות מתחילת הסדר'], ['never', 'אף פעם']],
      { value: g.lateAfterMinutes == null ? '' : g.lateAfterMinutes < 0 ? 'never' : 'minutes' });
    const lateMin = input({ type: 'number', min: 0, max: 600, inputmode: 'numeric', value: g.lateAfterMinutes != null && g.lateAfterMinutes >= 0 ? g.lateAfterMinutes : 15, 'aria-label': 'דקות עד איחור' });
    const heldKind = select([['', `כמו ההגדרה הכללית (${g0.threshold?.kind === 'percent' ? `${g0.threshold.value}%` : `${g0.threshold?.value ?? 15} תלמידים`})`], ['count', 'מספר תלמידים שנרשמו'], ['percent', 'אחוז מהקבוצה']],
      { value: g.held?.kind ?? '' });
    const heldVal = input({ type: 'number', min: 0, max: 1000, inputmode: 'numeric', value: g.held?.value ?? 15, 'aria-label': 'הסף' });
    // לכל סדר בנפרד: ריק = כמו ההגדרה של הקבוצה למעלה
    const groupLateText = () => (lateMode.value === 'never' ? 'אף פעם' : lateMode.value === 'minutes' ? `${lateMin.value || 0} דק׳` : 'לפי הסדר');
    const perSeder = new Map((g.lateRules ?? []).map(r => [r.sederId, r.minutes]));
    const sederRows = data.sedarim.map(sd => {
      const cur = perSeder.get(sd.id);
      const mode = select([['', ''], ['minutes', 'אחרי מספר דקות'], ['never', 'אף פעם']], { value: cur == null ? '' : cur < 0 ? 'never' : 'minutes', 'aria-label': `איחור ב${sd.name}`, style: { width: 'auto' } });
      const mins = input({ type: 'number', min: 0, max: 600, inputmode: 'numeric', value: cur != null && cur >= 0 ? cur : (sd.lateAfterMinutes ?? g0.lateAfterMinutes ?? 15), 'aria-label': `דקות עד איחור ב${sd.name}`, style: { width: '84px' } });
      const label = () => { mode.options[0].textContent = `כמו הקבוצה (${groupLateText() === 'לפי הסדר' ? lateText(sd.lateAfterMinutes ?? g0.lateAfterMinutes) : groupLateText()})`; mins.hidden = mode.value !== 'minutes'; };
      mode.addEventListener('change', label); label();
      return { sd, mode, mins, label };
    });
    const sederTable = el('div', { class: 'late-per-seder' }, sederRows.map(r => el('div', { class: 'late-row' }, el('span', { class: 'late-name' }, r.sd.name), el('div', { class: 'inline-row', style: { gap: '6px' } }, r.mode, r.mins))));
    const sync = () => { lateMin.hidden = lateMode.value !== 'minutes'; heldVal.hidden = !heldKind.value; sederRows.forEach(r => r.label()); };
    lateMode.addEventListener('change', sync); lateMin.addEventListener('input', sync); heldKind.addEventListener('change', sync); sync();
    const rules = (g.windowRules ?? []).map(r => ({ ...r }));
    const rulesHost = el('div', { style: { display: 'grid', gap: '8px' } });
    const drawRules = () => rulesHost.replaceChildren(...rules.map((r, i) => el('div', { class: 'inline-row', style: { flexWrap: 'wrap', gap: '6px', alignItems: 'center' } },
      select([['*', 'כל הסדרים'], ...data.sedarim.map(x => [x.id, x.name])], { value: r.sederId, 'aria-label': 'סדר', style: { width: 'auto' }, onchange: e => { r.sederId = e.target.value; } }),
      select([['after_end', 'דקות אחרי סוף הסדר'], ['from_start', 'דקות מתחילת הסדר']], { value: r.mode, 'aria-label': 'מתי נסגר', style: { width: 'auto' }, onchange: e => { r.mode = e.target.value; } }),
      input({ type: 'number', min: 0, max: 600, value: r.minutes, 'aria-label': 'דקות', style: { width: '90px' }, oninput: e => { r.minutes = Number(e.target.value); } }),
      button('', () => { rules.splice(i, 1); drawRules(); }, { iconName: 'trash', variant: 'quiet', ariaLabel: 'הסרת הכלל' }))),
      rules.length ? '' : el('p', { class: 'muted', style: { margin: 0 } }, `בלי כלל לקבוצה: החלון הכללי (${windowText(g0.window)}) או הכללים לכל סדר.`));
    drawRules();
    body.append(el('section', { class: 'card', 'data-group': g.id }, el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('div', { class: 'group-head', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } }, el('h3', { class: 'mini-title', style: { margin: 0 } }, g.name),
        g.isTest ? el('span', { class: 'tag tag-internal', title: 'התלמידים שלה לא נכנסים לרשימות, לסיכומים, לדוחות, לבוט ולהודעות האוטומטיות' }, 'קבוצת בדיקה') : null,
        el('span', { class: 'muted', style: { fontSize: '.85rem' } }, `${g.students ?? 0} תלמידים`),
        data.canCreate ? button('שינוי שם וסוג', () => groupDialog(g), { variant: 'quiet', size: 'sm', iconName: 'edit' }) : null),
      el('div', { class: 'form-grid' }, field('הצהרת הרושם', decl), field('סף ההצהרה (נוכחים)', declTh, { hint: 'ריק = לפי הסף של "התקיים רישום"' })),
      el('div', { class: 'form-grid' }, field('מתי רישום נחשב איחור', el('div', { class: 'inline-row', style: { gap: '6px' } }, lateMode, lateMin)),
        field('מתי סדר נחשב שהתקיים', el('div', { class: 'inline-row', style: { gap: '6px' } }, heldKind, heldVal))),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי איחור, לכל סדר בנפרד'), sederTable,
        el('p', { class: 'field-hint', style: { margin: 0 } }, 'ברירת המחדל: כמו "מתי רישום נחשב איחור" של הקבוצה. סדר שקובעים לו זמן משלו לא מושפע מהשינויים בהגדרה של הקבוצה.')),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'חלון הרישום של הקבוצה'), rulesHost,
        button('כלל נוסף', () => { rules.push({ sederId: '*', mode: 'after_end', minutes: 10 }); drawRules(); }, { variant: 'quiet', iconName: 'plus', size: 'sm' })),
      el('div', { class: 'form-actions' }, button('שמירה', async () => {
        try {
          await api('POST', '/api/group-settings/save', {
            groupId: g.id, declarationRequired: decl.value === 'required' ? true : decl.value === 'off' ? false : null,
            declarationThreshold: declTh.value === '' ? null : Number(declTh.value),
            lateAfterMinutes: lateMode.value === '' ? null : lateMode.value === 'never' ? -1 : Number(lateMin.value),
            held: heldKind.value ? { kind: heldKind.value, value: Number(heldVal.value) } : null,
            windowRules: rules.filter(r => Number.isInteger(Number(r.minutes))).map(r => ({ sederId: r.sederId, mode: r.mode, minutes: Number(r.minutes) })),
            lateRules: sederRows.filter(r => r.mode.value).map(r => ({ sederId: r.sd.id, minutes: r.mode.value === 'never' ? -1 : Number(r.mins.value) })),
          });
          toast(`ההגדרות של ${g.name} נשמרו`);
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary', iconName: 'check' })))));
  }
}

/**
 * round 22: a new registration group (g = null), or a group's new name and its test-group mark. Only for whoever manages the settings
 * (the server checks settings.manage again). A test group's students are left out of every list, summary, report, the bot and the
 * automatic messages; they show when the group is picked in a filter, or when one of them is opened.
 */
function groupDialog(g) {
  const name = input({ value: g?.name ?? '', maxlength: 60, autocomplete: 'off', 'aria-label': 'שם הקבוצה' });
  const test = el('input', { type: 'checkbox', checked: !!g?.isTest });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const hint = el('p', { class: 'field-hint', style: { margin: 0 } },
    'קבוצת בדיקה: התלמידים שלה לא נכנסים לשום רשימה, סיכום, דוח, גיליון, בוט או הודעה אוטומטית. רואים אותם רק מי שבוחר את הקבוצה בסינון של מסד התלמידים או של טבלת הנוכחות, מי שפותח תלמיד מהם, וחשבון הבודקים של Google Play.');
  const save = async () => {
    error.textContent = '';
    // a real group marked by mistake would vanish from everything: say how many students, and ask once more
    const n = g?.students ?? 0;
    if (g && test.checked && !g.isTest && n > 0) {               // a group with no students: nothing vanishes, no question
      const where = 'מהטאבלטים, מהרשימות, מהסיכומים, מהדוחות, מהבוט ומההודעות האוטומטיות';
      const message = n === 1
        ? `תלמיד אחד של "${g.name}" ייעלם ${where}. רואים אותו רק כשבוחרים את הקבוצה בסינון. אפשר לבטל את הסימון אחר כך.`
        : `${n} תלמידים של "${g.name}" ייעלמו ${where}. רואים אותם רק כשבוחרים את הקבוצה בסינון. אפשר לבטל את הסימון אחר כך.`;
      if (!(await confirmDialog({ title: 'סימון כקבוצת בדיקה', confirmLabel: 'לסמן כקבוצת בדיקה', danger: true, message }))) return;
    }
    try {
      if (g) await api('POST', '/api/settings/groups/update', { groupId: g.id, name: name.value, isTest: test.checked });
      else await api('POST', '/api/settings/groups/create', { name: name.value, isTest: test.checked });
      d.close();
      toast(g ? 'הקבוצה עודכנה' : `הקבוצה "${name.value.trim()}" נוצרה`);
      go('/registrars', { tab: 'groups' });
    } catch (err) { error.textContent = err.message; }
  };
  name.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  name.addEventListener('input', () => { error.textContent = ''; });
  const d = dialog({ title: g ? `שינוי שם וסוג: ${g.name}` : 'קבוצת רישום חדשה', size: 'sm', body: el('div', { class: 'form-stack' },
    field('שם הקבוצה', name, { hint: '2 עד 60 תווים. אי אפשר שתי קבוצות באותו שם.' }),
    el('label', { class: 'check' }, test, 'קבוצת בדיקה'), hint,
    g ? null : el('p', { class: 'field-hint', style: { margin: 0 } }, 'הקבוצה נוספת בסוף הרשימה, וכל ההגדרות שלה כמו ההגדרה הכללית. כדי שמשגיח יראה אותה, מוסיפים אותה לקבוצות שלו במסך המשתמשים.'),
    error),
    actions: [button(g ? 'שמירה' : 'יצירה', save, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  requestAnimationFrame(() => name.focus());
}
