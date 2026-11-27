// מסך הבוט ← גישת תלמידים: מי יכול לפנות לבוט. שיטה (רשימה / לפי סינון / כולם), חיפוש, פתיחה וחסימה לכמה יחד,
// ייבוא (מקבוצה באיבנט, מרשימת מספרים, מהסינון המתקדם) ויומן הגישה. חלוניות פתוחות גם מהכתובת: ?import=evant|phones|filter · ?log=1
import { el, api, load, icon, button, field, input, select, textarea, dialog, toast, emptyState, hebrewDateTime } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param } from '../nav.mjs';
import { saveConfig, filterLine, switchRow } from './bot.mjs';
import { nameMatches } from '../names.mjs';

const SOURCE = { manual: 'ידנית', import: 'מרשימת מספרים', evant: 'מקבוצה באיבנט', filter: 'לפי סינון', all: 'כל התלמידים', unique: 'מספר ייחודי' };
const WHY = { 'no-access': 'אין גישה', blocked: 'חסום', status: 'לא פעיל (מושהה / עזב)', 'not-unique': 'מספר משותף', 'not-in-evant': 'לא באיבנט', 'no-phone': 'אין מספר', 'evant-inactive': 'לא פעיל באיבנט' };
const ACTION = { open: 'נפתחה גישה', block: 'נחסם', remove: 'הוסר מהרשימה', import: 'ייבוא', mode: 'שינוי שיטה' };
const SHOW = [['all', 'כולם'], ['allowed', 'עם גישה'], ['none', 'בלי גישה'], ['blocked', 'חסומים']];
const withParam = (key, value, open) => { setParams({ [key]: value }, { push: true }); const d = open(); Promise.resolve(d).then(x => x?.root?.addEventListener('close', () => setParams({ [key]: null }))); return d; };

export default async function accessTab(state) {
  const data = await load('/api/bot/access');
  const cfg = state.cfg.students;
  const sel = new Set();
  let show = param('show') ?? 'all';
  let q = param('q') ?? '';
  let group = param('group') ?? '';
  const groups = [...new Map(data.students.map(s => [s.groupId, s.group])).entries()].filter(([id]) => id);
  const count = el('span', { class: 'muted bt-count', 'aria-live': 'polite' });
  const tbody = el('tbody');
  const bulk = el('div', { class: 'bt-bulk', hidden: true });

  const visible = () => data.students.filter(s => (show === 'all' || (show === 'allowed' ? s.allowed : show === 'blocked' ? s.state === 'blocked' : !s.allowed && s.state !== 'blocked'))
    && (!group || s.groupId === group) && (!q || nameMatches(s.name, q) || (s.phone ?? '').replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§')));
  const statePill = s => s.state === 'blocked' ? el('span', { class: 'pill pill-absent' }, 'חסום')
    : s.allowed ? el('span', { class: 'pill pill-present' }, 'יש גישה') : el('span', { class: 'pill pill-none' }, WHY[s.why] ?? 'אין גישה');
  const drawBulk = () => {
    bulk.hidden = !sel.size;
    bulk.replaceChildren(el('strong', {}, `${sel.size} נבחרו`),
      button('פתיחת גישה', () => setState('open'), { size: 'sm', variant: 'primary', iconName: 'check' }),
      button('חסימה', () => setState('blocked'), { size: 'sm', iconName: 'lock' }),
      button('הסרה מהרשימה', () => setState('remove'), { size: 'sm', variant: 'quiet' }),
      button('ניקוי הבחירה', () => { sel.clear(); draw(); }, { size: 'sm', variant: 'quiet' }));
  };
  const draw = () => {
    const list = visible();
    count.textContent = `${list.length} תלמידים`;
    tbody.replaceChildren(...list.slice(0, 600).map(s => {
      const box = el('input', { type: 'checkbox', checked: sel.has(s.id), 'aria-label': `בחירה: ${s.name}` });
      box.addEventListener('change', () => { if (box.checked) sel.add(s.id); else sel.delete(s.id); drawBulk(); });
      return el('tr', { class: s.allowed ? '' : 'bt-row-off' }, el('td', { class: 'check-col' }, box),
        el('th', { scope: 'row' }, el('a', { href: `/student/${encodeURIComponent(s.id)}` }, s.name), el('div', { class: 'muted small' }, s.group)),
        el('td', {}, s.phone ? el('a', { class: 'ltr bt-phone-num', dir: 'ltr', href: `tel:${s.phoneRaw}` }, s.phone) : el('span', { class: 'muted' }, 'אין מספר')),
        el('td', {}, statePill(s)),
        el('td', { class: 'muted small' }, s.source ? SOURCE[s.source] ?? s.source : '—', s.by ? el('div', {}, `${s.by}${s.at ? ` · ${hebrewDateTime(s.at)}` : ''}`) : null));
    }));
    if (list.length > 600) tbody.append(el('tr', {}, el('td', { colspan: 5, class: 'muted' }, `מוצגים 600 מתוך ${list.length}. אפשר לצמצם בחיפוש.`)));
    if (!list.length) tbody.append(el('tr', {}, el('td', { colspan: 5 }, emptyState('search', 'אין תלמידים להצגה', 'נסה חיפוש אחר או "כולם".'))));
    drawBulk();
  };
  async function setState(state2, ids = [...sel]) {
    if (!ids.length) return;
    try {
      const r = await api('POST', '/api/bot/access', { ids, state: state2 });
      toast(r.changed ? `עודכנו ${r.changed} תלמידים` : 'לא היה מה לשנות');
      sel.clear(); ctx.softReload?.();
    } catch (e) { toast(e.message, { kind: 'error' }); }
  }
  const allBox = el('input', { type: 'checkbox', 'aria-label': 'בחירת כל המוצגים' });
  allBox.addEventListener('change', () => { for (const s of visible()) if (allBox.checked) sel.add(s.id); else sel.delete(s.id); draw(); });

  const search = input({ type: 'search', placeholder: 'חיפוש בשם או במספר', value: q, 'aria-label': 'חיפוש' });
  search.addEventListener('input', () => { q = search.value.trim(); setParams({ q: q || null }); draw(); });
  const showSeg = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': 'הצגה' }, SHOW.map(([k, label]) => {
    const b = el('button', { type: 'button', 'aria-pressed': String(show === k) }, label);
    b.addEventListener('click', () => { show = k; setParams({ show: k === 'all' ? null : k }); for (const x of b.parentNode.children) x.setAttribute('aria-pressed', String(x === b)); draw(); });
    return b;
  }));
  const groupPick = select([['', 'כל הקבוצות'], ...groups], { value: group, 'aria-label': 'קבוצה', onchange: e => { group = e.target.value; setParams({ group: group || null }); draw(); } });

  const modeSeg = el('div', { class: 'bt-modes', role: 'radiogroup', 'aria-label': 'שיטת הגישה' }, state.data.options.accessModes.map(([k, label, hint]) => {
    const b = el('button', { type: 'button', class: 'bt-model', role: 'radio', 'aria-checked': String(cfg.access.mode === k) }, el('strong', {}, label), el('span', {}, hint));
    b.addEventListener('click', async () => { if (state.cfg.students.access.mode === k) return; if (await saveConfig(state, { students: { access: { mode: k } } })) ctx.softReload?.(); });
    return b;
  }));
  const c = data.counts;
  const stats = el('div', { class: 'bt-kpis bt-kpis-wide' },
    ...[['עם גישה', c.allowed], ['נפתחו ברשימה', c.open], ['חסומים', c.blocked], ['עם גישה ובלי מספר', c.noPhone, c.noPhone ? 'warn' : null],
      ...(cfg.access.mode === 'unique' ? [['מספר משותף', c.notUnique ?? 0], ['לא באיבנט', c.notInEvant ?? 0]] : [])].map(([label, n, tone]) => el('div', { class: `bt-kpi${tone ? ` bt-kpi-${tone}` : ''}` }, el('strong', {}, String(n)), el('span', {}, label))));

  const imports = el('div', { class: 'toolbar' },
    button('מקבוצה באיבנט', () => withParam('import', 'evant', () => evantDialog(data)), { size: 'sm', iconName: 'users' }),
    button('מרשימת מספרים', () => withParam('import', 'phones', () => phonesDialog()), { size: 'sm', iconName: 'list' }),
    button('לפי סינון', () => withParam('import', 'filter', () => filterImport()), { size: 'sm', iconName: 'filter' }),
    button('יומן הגישה', () => withParam('log', '1', () => logDialog()), { size: 'sm', iconName: 'history', variant: 'quiet' }));

  const node = el('div', { class: 'bt-stack' },
    el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, 'מי יכול לפנות לבוט')),
      el('div', { class: 'card-body' }, modeSeg,
        cfg.access.mode === 'filter' ? await filterLine(cfg.access.filter, 'הסינון: מי מקבל גישה (מתעדכן לבד כל הזמן)', f => saveConfig(state, { students: { access: { filter: f } } }).then(ok => { if (ok) ctx.softReload?.(); return ok; })) : null,
        cfg.access.mode === 'unique' ? el('p', { class: 'field-hint' }, data.evantContacts
          ? `אנשי הקשר מאיבנט: ${data.evantContacts.count} מספרים (מתעדכן כל עשר דקות). "מספר משותף": אותו מספר רשום גם לתלמיד אחר או להורה, ולכן לא עונים לו. אפשר לתקן את המספר בכרטיס, או לפתוח גישה ידנית כשהמספר באמת שלו.`
          : 'רשימת אנשי הקשר מאיבנט לא נטענה. הודעה שמגיעה מאיבנט נבדקת עדיין לפי ייחודיות המספר.') : null,
        el('p', { class: 'field-hint' }, 'בכל שיטה: מי שחסום כאן לא מקבל מענה, וגם לא תלמיד מושהה או שעזב. מספר שאינו של תלמיד עם גישה לא מקבל שום תשובה.'),
        // round 11 (bot-students): an SMS from a number that is not an active Evant contact gets no answer, as in the old bot
        switchRow('רק אנשי קשר פעילים באיבנט', 'כמו בבוט הישן: סמס ממספר שאינו איש קשר באיבנט, או שאיש הקשר נמחק או נחסם שם, לא נענה (בכל שיטה). כשאיבנט לא זמין, לא חוסמים בגלל זה.',
          cfg.access.evantCheck !== false, v => saveConfig(state, { students: { access: { evantCheck: v } } })), stats)),
    el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, 'פתיחת גישה לכמה יחד')),
      el('div', { class: 'card-body' }, el('p', { class: 'field-hint bt-section-hint' }, 'ייבוא פותח גישה לתלמידים שנמצאו. שום דבר לא משתנה באיבנט (רק קריאה של חברי הקבוצה).'), imports)),
    el('section', { class: 'card' },
      el('div', { class: 'card-body bt-access-tools' }, el('div', { class: 'toolbar' }, search, groupPick, count), showSeg, bulk),
      el('div', { class: 'table-wrap bt-access-table' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, el('th', { class: 'check-col' }, allBox), el('th', {}, 'תלמיד'), el('th', {}, 'טלפון'), el('th', {}, 'גישה'), el('th', {}, 'מאיפה'))), tbody))));
  draw();

  // ===== חלוניות =====
  function resultText(r) {
    return [`נמצאו ${r.matched} תלמידים מתוך ${r.phones} מספרים`, r.opened ? `נפתחה גישה ל־${r.opened}` : 'כולם כבר היו פתוחים',
      r.unmatched?.length ? `לא נמצאו: ${r.unmatched.length}` : null, r.ambiguous?.length ? `מספר של יותר מתלמיד אחד: ${r.ambiguous.length}` : null].filter(Boolean).join(' · ');
  }
  function evantDialog() {
    const gid = input({ type: 'number', inputmode: 'numeric', min: 1, value: '15711', 'aria-label': 'מספר הקבוצה באיבנט', dir: 'ltr' });
    const out = el('div', { 'aria-live': 'polite' });
    const d = dialog({ title: 'פתיחת גישה לחברי קבוצה באיבנט', body: el('div', { class: 'bt-stack-sm' },
      el('p', { class: 'muted' }, 'המערכת קוראת את מספרי הטלפון של חברי הקבוצה ופותחת גישה לתלמידים שהמספר שלהם רשום אצלנו. הקבוצה עצמה לא משתנה.'),
      data.evant ? null : el('p', { class: 'field-error' }, 'החיבור לאיבנט לא מאפשר קריאת קבוצות כרגע (צריך את המחבר של איבנט).'),
      field('מספר הקבוצה', gid, { hint: 'קבוצת הניסיון "נסיון מערכת AI" היא 15711' }), out),
    actions: [button('פתיחת גישה', async () => {
      try { const r = await api('POST', '/api/bot/access/evant', { groupId: Number(gid.value) }); out.replaceChildren(...[el('p', { class: 'notice notice-ok' }, resultText(r)), r.unmatched?.length ? el('details', {}, el('summary', {}, 'מספרים שלא נמצאו'), el('p', { class: 'ltr', dir: 'ltr' }, r.unmatched.join(', '))) : null].filter(Boolean)); }
      catch (e) { out.replaceChildren(el('p', { class: 'field-error' }, e.message)); }
    }, { variant: 'primary', busyLabel: 'קורא מאיבנט…' }), button('סגירה', () => { d.close(); ctx.softReload?.(); }, { variant: 'quiet' })] });
    return d;
  }
  function phonesDialog() {
    const area = textarea({ rows: 8, dir: 'ltr', placeholder: '+1 929 555 0101\n929-555-0102', 'aria-label': 'מספרי טלפון' });
    const out = el('div', { 'aria-live': 'polite' });
    const d = dialog({ title: 'פתיחת גישה לפי רשימת מספרים', body: el('div', { class: 'bt-stack-sm' }, el('p', { class: 'muted' }, 'מספר בכל שורה (או מופרדים בפסיקים). גישה נפתחת לתלמיד שהמספר שלו רשום אצלנו.'), area, out),
      actions: [button('פתיחת גישה', async () => {
        try { const r = await api('POST', '/api/bot/access/phones', { phones: area.value }); out.replaceChildren(...[el('p', { class: 'notice notice-ok' }, resultText(r)), r.unmatched?.length ? el('details', {}, el('summary', {}, 'מספרים שלא נמצאו'), el('p', { class: 'ltr', dir: 'ltr' }, r.unmatched.join(', '))) : null].filter(Boolean)); }
        catch (e) { out.replaceChildren(el('p', { class: 'field-error' }, e.message)); }
      }, { variant: 'primary' }), button('סגירה', () => { d.close(); ctx.softReload?.(); }, { variant: 'quiet' })] });
    return d;
  }
  async function filterImport() {
    const { openFilterDialog } = await import('../filter-builder.mjs');
    const d = await openFilterDialog({ title: 'פתיחת גישה לפי סינון', hint: 'גישה תיפתח לכל מי שמתאים עכשיו לסינון. מי שיתאים בעתיד לא ייפתח לבד (לזה יש את השיטה "לפי סינון").',
      onApply: async f => { setParams({ import: null }); if (!f) return; try { const r = await api('POST', '/api/bot/access/filter', { filter: f, state: 'open' }); toast(`${r.matched} מתאימים · נפתחה גישה ל־${r.changed}`); ctx.softReload?.(); } catch (e) { toast(e.message, { kind: 'error' }); } } });
    return d;
  }
  function logDialog() {
    const host = el('div', { class: 'bt-stack-sm' }, el('p', { class: 'muted' }, 'טוען…'));
    const d = dialog({ title: 'יומן הגישה לבוט', size: 'lg', body: host, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
    api('GET', '/api/bot/access/log?limit=200').then(r => host.replaceChildren(r.log.length ? el('ul', { class: 'bt-access-log' }, r.log.map(l => el('li', {},
      el('strong', {}, ACTION[l.action] ?? l.action), l.student ? ` · ${l.student}` : '', l.source ? el('span', { class: 'muted' }, ` · ${SOURCE[l.source] ?? l.source}`) : null,
      l.action === 'import' ? el('span', { class: 'muted' }, ` · ${l.detail.matched ?? 0} נמצאו, ${l.detail.opened ?? 0} נפתחו${l.detail.groupId ? ` (קבוצה ${l.detail.groupId})` : ''}${l.detail.note ? ` · ${l.detail.note}` : ''}`) : null,
      el('div', { class: 'muted small' }, `${hebrewDateTime(l.at)}${l.by ? ` · ${l.by}` : ''}`)))) : emptyState('history', 'היומן ריק', 'כל פתיחה, חסימה וייבוא יירשמו כאן.')),
    e => host.replaceChildren(el('p', { class: 'field-error' }, e.message)));
    return d;
  }
  if (!ctx.refreshing) {
    // opened from the address: closing the dialog takes the parameter out, so a refresh does not open it again
    const fromUrl = (key, open) => setTimeout(() => Promise.resolve(open()).then(d => d?.root?.addEventListener('close', () => setParams({ [key]: null }))), 0);
    const want = param('import');
    if (want === 'evant') fromUrl('import', evantDialog); else if (want === 'phones') fromUrl('import', phonesDialog); else if (want === 'filter') fromUrl('import', filterImport);
    if (param('log') === '1') fromUrl('log', logDialog);
  }
  return node;
}
