// רשימות מעקב. /tracking = כל הרשימות (מנהל: גם של המשגיחים) · /tracking/<id>/<לשונית> = רשימה אחת: התלמידים, ההתראות, הגיליונות וההיסטוריה.
// כל חלונית פתוחה גם מהכתובת: ?new=1 · ?edit=1 · ?add=1 · ?alert=new|<id> · ?sheet=new|fixed|<id>
import { el, api, load, icon, button, input, select, field, dialog, toast, confirmDialog, emptyState, avatar, statusPill, CELL_STATUS, hebrewDateTime, menuButton, loadPref, savePref } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go, href, setParams, param } from '../nav.mjs';
import { screen } from './common.mjs';
import { ALERT_KINDS, SPANS, DAYS, CHANNEL_LABEL, COLORS, SHEET_COLUMNS, DEFAULT_COLUMNS, DAY_ONLY, cleanSchedule, scheduleText } from '../tracking-shared.mjs';
import { nameMatches } from '../names.mjs';

const TABS = [['members', 'תלמידים', 'users'], ['alerts', 'התראות', 'bell'], ['sheets', 'גיליונות', 'table'], ['history', 'נשלחו', 'history']];
const pctText = a => (a == null ? '—' : `${Math.round(a * 100)}%`);
const pctColor = a => (a == null ? 'none' : a > 0.7 ? 'green' : a > 0.4 ? 'yellow' : 'red');
const ownerLine = l => (l.mine ? null : `של ${l.ownerName ?? ''}`);
/** פתיחת חלונית שנשמרת בכתובת: הפרמטר נכנס כשנפתחת, ויוצא כשנסגרת */
const withParam = (key, value, open) => { setParams({ [key]: value }, { push: true }); const d = open(); const close = d?.root ? () => setParams({ [key]: null }) : null; d?.root?.addEventListener('close', close); return d; };

export function render(segments = []) {
  const id = segments[0];
  return id ? renderList(id, TABS.some(t => t[0] === segments[1]) ? segments[1] : 'members') : renderAll();
}

// ===== כל הרשימות =====
function renderAll() {
  return screen('רשימות מעקב', async () => {
    const owner = param('owner') ?? 'me';
    const data = await load(`/api/tracking?owner=${encodeURIComponent(owner)}`);
    const reload = () => ctx.softReload?.();
    const newList = async () => { const { newListDialog } = await import('../tracking.mjs'); const lid = await newListDialog([]); setParams({ new: null }); if (lid) go(`/tracking/${lid}`); };
    const ownerPick = data.canManageAll ? el('div', { class: 'trk-owner', role: 'group', 'aria-label': 'של מי' },
      el('div', { class: 'segmented' }, [['me', 'שלי'], ['all', 'של כולם']].map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(owner === k), onclick: () => go('/tracking', { owner: k === 'me' ? null : k }) }, label))),
      select([['', 'לפי משגיח…'], ...(data.staff ?? []).filter(u => u.id !== ctx.me.id).map(u => [u.id, u.name])], { value: owner === 'me' || owner === 'all' ? '' : owner, 'aria-label': 'רשימות של משגיח', onchange: e => go('/tracking', { owner: e.target.value || null }) })) : null;
    const cardOf = l => el('a', { class: 'trk-card', href: href(`/tracking/${l.id}`), style: { '--trk': l.color } },
      el('div', { class: 'trk-card-head' }, el('h2', {}, l.title), l.absentToday ? el('span', { class: 'pill pill-absent', title: 'לא נכחו היום באף סדר' }, `${l.absentToday} לא נכחו היום`) : null),
      el('div', { class: 'trk-meta' }, el('span', {}, icon('users', { size: 15 }), `${l.count} תלמידים`), ownerLine(l) ? el('span', {}, icon('user', { size: 15 }), ownerLine(l)) : null,
        l.shares.length ? el('span', { title: l.shares.map(s => s.name).join(', ') }, icon('link', { size: 15 }), `משותפת עם ${l.shares.length}`) : null,
        l.sheets.length ? el('span', {}, icon('table', { size: 15 }), `${l.sheets.length} גיליונות`) : null),
      l.note ? el('p', { class: 'muted', style: { margin: 0 } }, l.note) : null,
      l.alerts.length ? el('ul', { class: 'trk-alerts' }, l.alerts.slice(0, 3).map(a => el('li', {}, icon('bell', { size: 15 }), el('span', {}, `${a.text} · ${a.scheduleText}${a.active ? '' : ' (כבויה)'}`))),
        l.alerts.length > 3 ? el('li', { class: 'muted' }, `ועוד ${l.alerts.length - 3}`) : null) : el('p', { class: 'muted small', style: { margin: 0 } }, 'בלי התראות עדיין'));
    const page = el('div', { class: 'page trk-page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'רשימות מעקב'),
        el('p', { class: 'page-sub' }, 'תלמידים שסימנת "למעקב", עם התראות על הנוכחות שלהם וגיליונות שמתעדכנים לבד.')),
        el('div', { class: 'page-actions' }, ownerPick, button('רשימה חדשה', () => withParam('new', 1, () => newList()), { variant: 'primary', iconName: 'plus' }))),
      data.lists.length ? el('div', { class: 'trk-grid' }, data.lists.map(cardOf), el('button', { type: 'button', class: 'trk-new-card', onclick: () => newList() }, icon('plus', { size: 28 }), 'רשימה חדשה'))
        : el('div', { class: 'card' }, emptyState('eye', owner === 'me' ? 'עוד אין לך רשימות מעקב' : 'אין רשימות להצגה',
          'יוצרים רשימה כאן, או מסמנים תלמידים "למעקב" מהכרטיס שלהם, מתפריט השם (לחיצה ימנית או ארוכה), או מבחירה במסד התלמידים.', button('רשימה חדשה', () => newList(), { variant: 'primary', iconName: 'plus' }))));
    if (param('new') === '1' && !ctx.refreshing) setTimeout(newList, 0);
    void reload;
    return page;
  });
}

// ===== רשימה אחת =====
function renderList(id, tab) {
  return screen('רשימת מעקב', async () => {
    let data;
    try { data = await load(`/api/tracking/list?id=${encodeURIComponent(id)}`); }
    catch (e) { if (e.status === 404) return el('div', { class: 'page' }, el('div', { class: 'card' }, emptyState('eye', 'הרשימה לא נמצאה', 'אולי נמחקה, או שלא שותפה איתך.', el('a', { class: 'btn btn-primary', href: '/tracking' }, 'לכל הרשימות')))); throw e; }
    const L = data.list;
    ctx.setTitle(L.title);
    ctx.aiContext = { screen: `רשימת מעקב: ${L.title}`, studentIds: L.studentIds.slice(0, 60) };
    const reload = () => { ctx.refreshTracking?.(); return ctx.softReload?.(); };
    const run = async (body, label = 'נשלח') => {
      try { const r = await api('POST', '/api/tracking/run', body); toast(r.sent ? (r.held ? `${label}: יישלח במוצאי שבת / יום טוב` : label) : 'אין כרגע מה לדווח'); reload(); } catch (e) { toast(e.message, { kind: 'error' }); }
    };
    const more = menuButton('עוד', [
      ['שלח לי סיכום של היום', () => run({ listId: L.id, kind: 'summary' }, 'הסיכום נשלח אליך'), 'send'],
      L.canEdit ? ['הגדרות הרשימה', () => withParam('edit', 1, () => editListDialog(L, data, reload)), 'settings'] : null,
      ctx.can('ai.use') ? ['שאלה ל־AI על הרשימה', () => ctx.openAssistant?.({ context: { screen: `רשימת מעקב: ${L.title}`, studentIds: L.studentIds.slice(0, 60) }, prompt: `סכם את מצב התלמידים ברשימת המעקב "${L.title}" (list_id: ${L.id}): מי השתפר, מי נחלש, ומה כדאי לעשות.`, autoSend: true }), 'sparkles'] : null,
      L.canAdmin ? ['מחיקת הרשימה', async () => {
        if (!(await confirmDialog({ title: 'מחיקת רשימת מעקב', message: `למחוק את "${L.title}" עם ההתראות שלה? הגיליונות יפסיקו להתעדכן (הקבצים נשארים ב־Drive). אי אפשר לבטל.`, confirmLabel: 'מחיקה', danger: true }))) return;
        try { await api('POST', '/api/tracking/delete', { id: L.id }); toast('הרשימה נמחקה'); ctx.refreshTracking?.(); go('/tracking'); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, 'trash'] : null,
    ].filter(Boolean), { iconName: 'settings', variant: 'quiet' });
    const head = el('header', { class: 'page-head trk-head' },
      el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, el('span', { class: 'trk-dot', style: { '--trk': L.color, width: '16px', height: '16px' } }), L.title),
        el('div', { class: 'trk-meta' }, el('span', {}, icon('users', { size: 15 }), `${L.count} תלמידים`), L.hidden ? el('span', {}, `ועוד ${L.hidden} שאינם בהרשאה שלך`) : null,
          el('span', {}, icon('user', { size: 15 }), L.mine ? 'הרשימה שלך' : `של ${L.ownerName ?? ''}`),
          L.shares.length ? el('span', {}, icon('link', { size: 15 }), `משותפת עם ${L.shares.map(s => s.name).join(', ')}`) : null,
          L.access === 'view' ? el('span', { class: 'tag' }, 'צפייה בלבד') : null),
        L.note ? el('p', { class: 'muted', style: { margin: '4px 0 0' } }, L.note) : null),
      el('div', { class: 'page-actions' }, L.canEdit ? button('הוספת תלמידים', () => withParam('add', 1, () => addStudents(L, data, reload)), { iconName: 'plus' }) : null, more));
    const back = el('a', { href: '/tracking', class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'לכל הרשימות');
    const nav = el('div', { class: 'tabs', role: 'tablist' }, TABS.map(([k, label]) => el('a', { role: 'tab', class: 'tab', href: href(`/tracking/${L.id}/${k === 'members' ? '' : k}`.replace(/\/$/, '')), 'aria-selected': String(k === tab) },
      label, k === 'alerts' && L.alerts.length ? ` (${L.alerts.length})` : k === 'sheets' && L.sheets.length ? ` (${L.sheets.length})` : '')));
    const body = el('div', { class: 'page', role: 'tabpanel' });
    const panels = { members: membersTab, alerts: alertsTab, sheets: sheetsTab, history: historyTab };
    panels[tab](body, data, reload, run);
    // חלוניות מהכתובת
    if (!ctx.refreshing) setTimeout(() => {
      if (param('edit') === '1' && L.canEdit) editListDialog(L, data, reload);
      else if (param('add') === '1' && L.canEdit) addStudents(L, data, reload);
      else if (param('alert')) { const a = param('alert') === 'new' ? null : L.alerts.find(x => String(x.id) === param('alert')); if (param('alert') === 'new' || a) alertDialog(L, data, a, reload); }
      else if (param('sheet') && L.canEdit) { const s = L.sheets.find(x => x.id === param('sheet')); if (s || param('sheet') === 'new') sheetDialog(L, data, s ?? null, reload); }
    }, 0);
    return el('div', { class: 'page' }, back, head, nav, body);
  });
}

// ===== תלמידים =====
/** משבצת של סדר היום: שם הסדר והרישום (נוכח, איחור עם דקות, חסר, באישור) */
function todayPill(t) {
  const st = CELL_STATUS[t.code];
  if (!st || st === 'none') return el('span', { class: 'pill pill-none', title: 'לא התקיים רישום' }, `${t.name} —`);
  const p = statusPill(st, t.code === 'L' ? ([t.minutes != null ? `${t.minutes} דק׳` : '', t.approved ? 'באישור' : ''].filter(Boolean).join(' · ') || null) : null);
  p.prepend(`${t.name} `);
  return p;
}
/** הסדרים של היום: רק כשהתקיים רישום לפחות באחד מהם */
const todayRow = m => (m.today.some(t => ['P', 'L', 'A', 'R', 'S', 's'].includes(t.code)) ? m.today.map(todayPill)
  : el('span', { class: 'muted small' }, m.today.length ? 'היום עוד לא התקיים רישום' : 'היום אין סדרים'));

function membersTab(body, data, reload) {
  const L = data.list;
  const st = { q: '', sort: loadPref('trkSort', 'name'), selected: new Set() };
  const host = el('div', {});
  const selHost = el('div', {});
  const noteTimers = new Map();
  const saveNote = (sid, value) => {
    clearTimeout(noteTimers.get(sid));
    noteTimers.set(sid, setTimeout(async () => { try { await api('POST', '/api/tracking/members', { id: L.id, notes: { [sid]: value } }); } catch (e) { toast(e.message, { kind: 'error' }); } }, 700));
  };
  const weak = m => (!m.todayInfo.held ? 3 : m.todayInfo.allDayAbsent ? -1 : m.todayInfo.attended / m.todayInfo.held);
  const list = () => data.members.filter(m => !st.q || nameMatches(m.name, st.q))
    .sort((a, b) => (st.sort === 'today' ? weak(a) - weak(b) : st.sort === 'week' ? (a.week.actual ?? 2) - (b.week.actual ?? 2) : st.sort === 'year' ? (a.year?.actual ?? 2) - (b.year?.actual ?? 2) : 0) || a.name.localeCompare(b.name, 'he'));
  const row = m => el('li', { class: `trk-member${st.selected.has(m.id) ? ' selected' : ''}${m.todayInfo.allDayAbsent ? ' absent-day' : ''}` },
    el('input', { type: 'checkbox', class: 'row-check', checked: st.selected.has(m.id), 'aria-label': `בחירת ${m.name}`, onchange: e => { if (e.target.checked) st.selected.add(m.id); else st.selected.delete(m.id); drawSel(); e.target.closest('li').classList.toggle('selected', e.target.checked); } }),
    avatar(m, { size: 40 }),
    el('div', { class: 'trk-who' }, el('a', { href: href(`/student/${encodeURIComponent(m.id)}/attendance`), 'data-student-id': m.id }, m.name),
      el('small', { class: 'muted' }, [m.group, m.yeshiva, m.status === 'suspended' ? 'מושהה' : null].filter(Boolean).join(' · '))),
    el('div', { class: 'trk-nums' },
      m.streak >= 2 ? el('span', { class: 'pill pill-absent', title: 'חיסורים רצופים עד היום' }, `${m.streak} ברצף`) : null,
      el('span', { class: `pct pct-${pctColor(m.week.actual)}`, title: '7 הימים האחרונים' }, el('strong', {}, pctText(m.week.actual)), el('small', {}, 'שבוע')),
      el('span', { class: `pct pct-${m.year?.color ?? 'none'}`, title: 'מתחילת השנה' }, el('strong', {}, m.year?.primary ?? '—'), el('small', {}, 'שנה'))),
    el('div', { class: 'trk-today', 'aria-label': 'היום' }, todayRow(m)),
    L.canEdit ? el('div', { class: 'trk-note' }, icon('edit', { size: 14 }), input({ value: m.note ?? '', maxlength: 300, placeholder: 'למה במעקב…', 'aria-label': `למה ${m.name} במעקב`, oninput: e => saveNote(m.id, e.target.value) }))
      : m.note ? el('div', { class: 'trk-note muted small' }, m.note) : null,
    m.lists.length ? el('div', { class: 'trk-other' }, m.lists.map(l => el('a', { class: 'tag', href: href(`/tracking/${l.id}`) }, el('span', { class: 'trk-dot', style: { '--trk': l.color, width: '8px', height: '8px' } }), l.title))) : null);
  function drawSel() {
    const ids = [...st.selected];
    selHost.replaceChildren(el('div', { class: 'selection-bar', role: 'group', 'aria-label': 'בחירת תלמידים' },
      el('span', { class: 'selection-count', 'aria-live': 'polite' }, ids.length ? `נבחרו ${ids.length} מתוך ${data.members.length}` : `${data.members.length} ברשימה`),
      button('בחר הכל', () => { for (const m of list()) st.selected.add(m.id); draw(); }, { variant: 'quiet', size: 'sm' }),
      button('נקה בחירה', () => { st.selected.clear(); draw(); }, { variant: 'quiet', size: 'sm' }),
      ids.length && L.canEdit ? button('הסרה מהרשימה', async () => {
        if (!(await confirmDialog({ title: 'הסרה מהרשימה', message: `להסיר ${ids.length === 1 ? 'תלמיד אחד' : `${ids.length} תלמידים`} מ"${L.title}"?`, confirmLabel: 'הסרה', danger: true }))) return;
        try { const r = await api('POST', '/api/tracking/members', { id: L.id, remove: ids }); toast(`הוסרו ${r.removed}`); reload(); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { variant: 'quiet', size: 'sm', iconName: 'trash' }) : null,
      ids.length ? button('גם לרשימה אחרת', () => ctx.openTracking?.(ids, { names: Object.fromEntries(data.members.map(m => [m.id, m.name])), onSaved: reload }), { size: 'sm', iconName: 'eye' }) : null,
      ids.length && ctx.can('messages.send') ? button('הודעה', () => go('/sms', { tab: 'send', students: ids }), { size: 'sm', iconName: 'message' }) : null));
  }
  function draw() {
    const shown = list();
    drawSel();
    host.replaceChildren(!data.members.length ? el('div', { class: 'card' }, emptyState('users', 'אין עדיין תלמידים ברשימה', L.canEdit ? 'מוסיפים כאן, או מסמנים "למעקב" מהכרטיס של תלמיד ומתפריט השם.' : null,
      L.canEdit ? button('הוספת תלמידים', () => addStudents(L, data, reload), { variant: 'primary', iconName: 'plus' }) : null))
      : shown.length ? el('ul', { class: 'trk-members' }, shown.map(row)) : el('p', { class: 'muted' }, 'אין תלמידים שמתאימים לחיפוש.'));
  }
  const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', placeholder: 'חיפוש ברשימה…', 'aria-label': 'חיפוש ברשימה', oninput: e => { st.q = e.target.value; draw(); } }));
  const sort = select([['name', 'לפי שם'], ['today', 'החלשים היום קודם'], ['week', 'נוכחות השבוע: מהנמוכה'], ['year', 'מתחילת השנה: מהנמוכה']], { value: st.sort, 'aria-label': 'מיון', onchange: e => { st.sort = e.target.value; savePref('trkSort', st.sort); draw(); } });
  body.append(...[data.members.length > 6 ? el('div', { class: 'toolbar' }, search, sort) : null, selHost, host].filter(Boolean));
  draw();
}

async function addStudents(L, data, reload) {
  const all = (await load('/api/students')).students;
  const have = new Set(data.members.map(m => m.id));
  const pick = new Set();
  const { studentPicker } = await import('./picker.mjs');
  const note = input({ maxlength: 300, placeholder: 'למה במעקב (לא חובה)', 'aria-label': 'למה במעקב' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: `הוספת תלמידים ל"${L.title}"`, size: 'lg', body: el('div', { class: 'trk-form' }, studentPicker({ all: all.filter(s => !have.has(s.id)), chosen: pick }), field('למה במעקב', note), err), actions: [
    button('הוספה', async () => {
      if (!pick.size) { err.textContent = 'לא נבחרו תלמידים.'; return; }
      try { const r = await api('POST', '/api/tracking/members', { id: L.id, add: [...pick], note: note.value || undefined }); d.close(); toast(`נוספו ${r.added}`); reload(); } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  d.root.addEventListener('close', () => setParams({ add: null }));
  return d;
}

// ===== הגדרות הרשימה: שם, הערה, צבע, של מי, שיתוף =====
function editListDialog(L, data, reload) {
  const title = input({ maxlength: 120, value: L.title, 'aria-label': 'שם הרשימה' });
  const note = input({ maxlength: 1000, value: L.note ?? '', placeholder: 'הערה על הרשימה (לא חובה)', 'aria-label': 'הערה' });
  let color = L.color;
  const colors = el('div', { class: 'trk-colors', role: 'group', 'aria-label': 'צבע' });
  const drawColors = () => colors.replaceChildren(...COLORS.map(c => el('button', { type: 'button', class: 'trk-color', style: { '--trk': c }, 'aria-pressed': String(c === color), 'aria-label': `צבע ${c}`, onclick: () => { color = c; drawColors(); } })));
  drawColors();
  const staff = (data.staff ?? []).filter(u => u.id !== L.ownerId);
  const owner = data.canManageAll && data.staff ? select(data.staff.map(u => [u.id, u.name]), { value: L.ownerId, 'aria-label': 'של מי הרשימה' }) : null;
  const shares = new Map(L.shares.map(s => [s.userId, s.edit]));
  const usersHost = el('div', { class: 'trk-users' });
  const drawUsers = () => { const top = usersHost.scrollTop; usersHost.replaceChildren(...staff.filter(u => u.id !== owner?.value).map(u => el('div', { class: 'trk-user' },
    el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: shares.has(u.id), onchange: e => { if (e.target.checked) shares.set(u.id, false); else shares.delete(u.id); drawUsers(); } }), u.name),
    shares.has(u.id) ? el('label', { class: 'check small' }, el('input', { type: 'checkbox', checked: !!shares.get(u.id), onchange: e => shares.set(u.id, e.target.checked) }), 'גם עריכה') : null))); usersHost.scrollTop = top; };
  drawUsers();
  owner?.addEventListener('change', drawUsers);
  const err = el('p', { class: 'field-error', role: 'alert' });
  const shareBox = L.canAdmin && staff.length ? el('fieldset', { class: 'form-section' }, el('legend', {}, 'שיתוף'),
    el('div', { class: 'selection-bar' }, el('span', { class: 'selection-count' }, 'רואים את הרשימה ואת ההתראות שלה'),
      button('בחר הכל', () => { for (const u of staff) if (!shares.has(u.id)) shares.set(u.id, false); drawUsers(); }, { variant: 'quiet', size: 'sm' }),
      button('נקה', () => { shares.clear(); drawUsers(); }, { variant: 'quiet', size: 'sm' })), usersHost) : null;
  const d = dialog({ title: 'הגדרות הרשימה', size: 'md', body: el('div', { class: 'trk-form' }, field('שם', title, { required: true }), field('הערה', note), el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'צבע'), colors),
    owner ? field('של מי הרשימה', owner, { hint: 'ההתראות של מי שהרשימה שלו עוברות אליו.' }) : null, shareBox, err),
  actions: [button('שמירה', async () => {
    err.textContent = '';
    try {
      await api('POST', '/api/tracking/save', { id: L.id, title: title.value, note: note.value, color, ...(owner ? { ownerId: owner.value } : {}), ...(L.canAdmin ? { shares: [...shares].map(([userId, edit]) => ({ userId, edit })) } : {}) });
      d.close(); toast('נשמר'); reload();
    } catch (e) { err.textContent = e.message; }
  }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  d.root.addEventListener('close', () => setParams({ edit: null }));
  return d;
}

// ===== התראות =====
function alertsTab(body, data, reload, run) {
  const L = data.list;
  const rowOf = a => el('li', { class: `trk-alert${a.active ? '' : ' off'}` },
    el('div', { class: 'trk-alert-main' }, el('strong', {}, a.title ? `${a.title}: ${a.text}` : a.text),
      el('span', { class: 'muted small' }, [a.scheduleText, ['במערכת', ...a.channels.map(c => CHANNEL_LABEL[c])].join(', '), a.mine ? null : `אל ${a.userName ?? ''}`, a.active ? null : 'כבויה'].filter(Boolean).join(' · ')),
      a.active && a.nextRunAt ? el('span', { class: 'muted small' }, `הבאה: ${hebrewDateTime(a.nextRunAt)}`) : null,
      a.lastResult ? el('span', { class: 'muted small' }, `אחרונה (${a.lastRunAt ? hebrewDateTime(a.lastRunAt) : ''}): ${a.lastResult}`) : null),
    el('div', { class: 'row-actions' },
      a.canEdit ? button('עריכה', () => withParam('alert', a.id, () => alertDialog(L, data, a, reload)), { size: 'sm', variant: 'quiet', iconName: 'edit' }) : null,
      a.canEdit ? button('שלח עכשיו', () => run({ alertId: a.id }), { size: 'sm', variant: 'quiet', iconName: 'send' }) : null,
      a.canEdit ? button('', async () => {
        if (!(await confirmDialog({ title: 'מחיקת התראה', message: `למחוק את ההתראה "${a.title || a.text}"?`, confirmLabel: 'מחיקה', danger: true }))) return;
        try { await api('POST', '/api/tracking/alerts/delete', { id: a.id }); toast('נמחקה'); reload(); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { size: 'sm', variant: 'quiet', iconName: 'trash', ariaLabel: 'מחיקת ההתראה', title: 'מחיקה' }) : null));
  body.append(el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'התראות על התלמידים ברשימה'),
    el('div', { class: 'card-actions' }, button('התראה חדשה', () => withParam('alert', 'new', () => alertDialog(L, data, null, reload)), { variant: 'primary', size: 'sm', iconName: 'plus' }))),
  el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
    L.alerts.length ? el('ul', { class: 'trk-alert-list' }, L.alerts.map(rowOf))
      : el('p', { class: 'muted', style: { margin: 0 } }, 'למשל: סיכום הנוכחות של כולם כל ערב ב־21:45, או הודעה רק כשמישהו לא נכח יום שלם. כל התראה בזמן ובערוץ משלה (במערכת, מייל, סמס, וואטסאפ).'),
    el('p', { class: 'muted small', style: { margin: 0 } }, 'שעון ניו יורק. בשבת וביום טוב לא נשלח דבר: מה שהגיע זמנו נשלח במוצאי שבת או יום טוב.'))));
}

function alertDialog(L, data, a, reload) {
  const o = a?.options ?? {};
  let kind = a?.kind ?? 'summary';
  let span = o.span ?? 'day';
  let order = o.order ?? 'name';
  const sched = cleanSchedule(a?.schedule ?? { every: 'daily', days: [0, 1, 2, 3, 4, 5], times: ['21:45'] });
  let every = sched.every;
  const days = new Set(sched.days);
  const times = [...sched.times];
  const chans = new Set(a?.channels ?? loadPref('trkChannels', []));
  const me = { email: data.myEmail, phone: data.myPhone };
  const title = input({ maxlength: 120, value: a?.title ?? '', placeholder: 'שם להתראה (לא חובה)', 'aria-label': 'שם ההתראה' });
  const min = input({ type: 'number', min: 0, max: 20, value: o.min ?? 3, inputmode: 'numeric', style: { width: '90px' }, 'aria-label': 'יותר מכמה סדרים' });
  const onlyNew = el('input', { type: 'checkbox', checked: !!o.onlyNew });
  const active = el('input', { type: 'checkbox', checked: a ? a.active : true });
  const recipients = data.staff ? [[L.ownerId, L.ownerName], ...L.shares.map(s => [s.userId, s.name]), [ctx.me.id, ctx.me.name]].filter((x, i, arr) => arr.findIndex(y => y[0] === x[0]) === i) : [[ctx.me.id, ctx.me.name]];
  const who = recipients.length > 1 && L.canEdit ? select(recipients.map(([uid, name]) => [uid, uid === ctx.me.id ? `${name} (אני)` : name]), { value: a?.userId ?? ctx.me.id, 'aria-label': 'למי' }) : null;
  const addr = Object.fromEntries(Object.keys(CHANNEL_LABEL).map(k => [k, input({ type: 'text', dir: 'ltr', value: a?.targets?.[k]?.join(', ') ?? (k === 'email' ? me.email : me.phone) ?? '', 'aria-label': `${CHANNEL_LABEL[k]} אל` })]));
  let builder = null;
  const kindHost = el('div', { class: 'trk-kinds', role: 'group', 'aria-label': 'מה לשלוח' });
  const optsHost = el('div', { style: { display: 'grid', gap: '10px' } });
  const whenHost = el('div', { style: { display: 'grid', gap: '10px' } });
  const howHost = el('div', { style: { display: 'grid', gap: '8px' } });
  const preview = el('pre', { class: 'trk-body trk-preview', dir: 'auto', hidden: true });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const seg = (items, value, onPick, label) => el('div', { class: 'segmented', role: 'group', 'aria-label': label }, items.map(([k, t]) => el('button', { type: 'button', 'aria-pressed': String(value === k), onclick: () => onPick(k) }, t)));

  function drawKinds() {
    kindHost.replaceChildren(...ALERT_KINDS.map(([k, label, hint]) => el('button', { type: 'button', class: 'trk-kind', 'aria-pressed': String(kind === k), onclick: () => { kind = k; if (DAY_ONLY.has(k) && span === 'week') span = 'day'; drawKinds(); drawOpts(); } },
      el('strong', {}, k === 'improved' ? 'מי שנכח ביותר מ־X סדרים' : label), el('small', {}, hint))));
  }
  async function drawOpts() {
    const spans = DAY_ONLY.has(kind) || kind === 'filter' ? SPANS.filter(s => s[0] !== 'week') : SPANS;
    const parts = [el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'על איזה יום'), seg(spans, span, k => { span = k; drawOpts(); }, 'על איזה יום'))];
    if (kind === 'summary') parts.push(el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'סדר התלמידים'), seg([['name', 'לפי שם'], ['worst', 'החלשים קודם']], order, k => { order = k; drawOpts(); }, 'סדר התלמידים')));
    if (kind === 'improved') parts.push(field('יותר מכמה סדרים ביום', min));
    if (kind === 'filter') {
      if (!builder) {
        const { filterBuilder, filterLookups } = await import('../filter-builder.mjs');
        builder = filterBuilder({ value: o.filter ?? { op: 'and', rules: [{ field: 'attendance', cmp: 'lt', value: 60, period: { kind: 'week' } }] }, lookups: await filterLookups(), counter: false });
      }
      parts.push(el('p', { class: 'muted small', style: { margin: 0 } }, 'הכלל נבדק רק על התלמידים שברשימה.'), builder);
    }
    if (kind !== 'summary') parts.push(el('label', { class: 'check' }, onlyNew, 'רק תלמידים שלא הופיעו בפעם הקודמת'));
    optsHost.replaceChildren(...parts);
  }
  function drawWhen() {
    const timeRow = el('div', { class: 'trk-times' }, ...times.map((t, i) => {
      const box = input({ type: 'time', value: t, 'aria-label': `שעה ${i + 1}`, onchange: e => { times[i] = e.target.value; } });
      return el('span', { class: 'inline-row', style: { gap: '4px', alignItems: 'center' } }, box, times.length > 1 ? el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת השעה', onclick: () => { times.splice(i, 1); drawWhen(); } }, icon('x', { size: 16 })) : null);
    }), every === 'daily' && times.length < 6 ? button('עוד שעה', () => { times.push('08:00'); drawWhen(); }, { variant: 'quiet', size: 'sm', iconName: 'plus' }) : null);
    whenHost.replaceChildren(
      seg([['daily', 'בימים שאבחר'], ['weekly', 'פעם בשבוע']], every, k => { every = k; if (k === 'weekly') { if (span === 'day' && kind === 'summary') span = 'week'; times.splice(1); } drawWhen(); drawOpts(); }, 'תדירות'),
      every === 'daily' ? el('div', { style: { display: 'grid', gap: '6px' } },
        el('div', { class: 'chips', role: 'group', 'aria-label': 'באילו ימים' }, DAYS.map((name, i) => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(days.has(i)), onclick: () => { if (days.has(i)) days.delete(i); else days.add(i); drawWhen(); } }, name))),
        el('div', { class: 'inline-row' }, button('ראשון עד שישי', () => { days.clear(); [0, 1, 2, 3, 4, 5].forEach(d => days.add(d)); drawWhen(); }, { variant: 'quiet', size: 'sm' }),
          button('כל הימים', () => { [0, 1, 2, 3, 4, 5, 6].forEach(d => days.add(d)); drawWhen(); }, { variant: 'quiet', size: 'sm' }), button('נקה', () => { days.clear(); drawWhen(); }, { variant: 'quiet', size: 'sm' })))
        : field('באיזה יום', select(DAYS.map((n, i) => [String(i), n]), { value: String([...days][0] ?? 0), 'aria-label': 'באיזה יום', onchange: e => { days.clear(); days.add(Number(e.target.value)); } })),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, every === 'daily' ? 'באיזו שעה (אפשר כמה)' : 'באיזו שעה'), timeRow),
      el('p', { class: 'muted small', style: { margin: 0 } }, 'שעון ניו יורק. בשבת וביום טוב לא נשלח, ומה שהגיע זמנו נשלח במוצאי שבת או יום טוב.'));
  }
  function drawHow() {
    const other = who && who.value !== ctx.me.id;
    howHost.replaceChildren(el('div', { class: 'chips', role: 'group', 'aria-label': 'ערוצים (אפשר כמה)' }, el('span', { class: 'chip', 'aria-pressed': 'true', title: 'תמיד: בפעמון למעלה' }, 'במערכת'),
      ...Object.entries(CHANNEL_LABEL).map(([k, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(chans.has(k)), onclick: () => { if (chans.has(k)) chans.delete(k); else chans.add(k); savePref('trkChannels', [...chans]); drawHow(); } }, label))),
    ...(other ? (chans.size ? [el('p', { class: 'field-hint', style: { margin: 0 } }, `יישלח לכתובות של ${who.selectedOptions[0]?.textContent ?? ''} כפי שמוגדרות במערכת.`)] : [])
      : [...chans].map(k => field(`${CHANNEL_LABEL[k]} אל`, addr[k], { hint: 'אפשר כמה, מופרדים בפסיק' }))));
  }
  who?.addEventListener('change', drawHow);
  drawKinds(); drawOpts(); drawWhen(); drawHow();
  const bodyOf = () => ({ listId: L.id, kind, title: title.value, options: { span, order, min: Number(min.value), onlyNew: onlyNew.checked, ...(kind === 'filter' ? { filter: builder?.value } : {}) } });
  const d = dialog({ title: a ? 'עריכת התראה' : `התראה חדשה: ${L.title}`, size: 'lg', body: el('div', { class: 'trk-form' },
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מה לשלוח'), kindHost, el('div', { style: { marginTop: '12px' } }, optsHost)),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי'), whenHost),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'איך'), howHost, who ? el('div', { style: { marginTop: '10px' } }, field('למי', who)) : null),
    field('שם ההתראה', title), el('label', { class: 'check' }, active, 'ההתראה פעילה'), preview, err),
  actions: [
    button('שמירה', async () => {
      err.textContent = '';
      if (kind === 'filter' && !builder?.value) { err.textContent = 'צריך לבחור לפחות כלל אחד.'; return; }
      if (every === 'daily' && !days.size) { err.textContent = 'צריך לבחור לפחות יום אחד.'; return; }
      const other = who && who.value !== ctx.me.id;
      try {
        await api('POST', '/api/tracking/alerts/save', { id: a?.id, ...bodyOf(), schedule: { every, days: [...days], times: times.filter(Boolean) }, channels: [...chans], active: active.checked, userId: who?.value,
          ...(other ? {} : { targets: Object.fromEntries([...chans].map(k => [k, addr[k].value.split(/[,;\s]+/).filter(Boolean)])) }) });
        d.close(); toast(`ההתראה נשמרה: ${scheduleText({ every, days: [...days], times })}`); reload();
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'check' }),
    button('תצוגה מקדימה', async () => {
      err.textContent = '';
      try { const r = await api('POST', '/api/tracking/preview', bodyOf()); preview.hidden = false; preview.textContent = `${r.noAttendance ? 'שים לב: ביום הזה עוד לא התקיים רישום. ביום בלי רישום ההתראה לא שולחת סיכום.\n\n' : ''}${r.body ? `${r.title}\n\n${r.body}` : 'אין כרגע מה לדווח.'}`; preview.scrollIntoView({ block: 'nearest' }); }
      catch (e) { err.textContent = e.message; }
    }, { iconName: 'eye' }),
    button('ביטול', () => d.close(), { variant: 'quiet' })] });
  d.root.addEventListener('close', () => setParams({ alert: null }));
  return d;
}

// ===== גיליונות =====
function sheetsTab(body, data, reload) {
  const L = data.list;
  const fixed = L.sheets.find(s => s.kind === 'fixed');
  const dyn = L.sheets.filter(s => s.kind === 'dynamic');
  const status = s => [s.lastSync ? `עודכן ${hebrewDateTime(s.lastSync)}` : 'עוד לא נכתב', s.students != null ? `${s.students} תלמידים` : null].filter(Boolean).join(' · ');
  const act = async (path, sheet, label) => { try { await api('POST', path, { id: sheet.id }); toast(label); reload(); } catch (e) { toast(e.message, { kind: 'error' }); } };
  const rowOf = s => el('li', { class: 'trk-sheet' },
    el('div', { class: 'trk-sheet-main' }, el('strong', {}, s.title), el('span', { class: 'muted small' }, status(s)),
      s.kind === 'dynamic' ? el('span', { class: 'muted small' }, [s.settings.students ? `${s.settings.students.length} תלמידים שנבחרו` : 'כל התלמידים', s.settings.filter ? 'עם כלל סינון' : null, `${s.settings.columns.length} עמודות`, s.settings.days ? `${s.settings.days} ימים ביומי` : 'בלי לשונית יומית'].filter(Boolean).join(' · ')) : null,
      s.lastError ? el('span', { class: 'field-error', style: { margin: 0 } }, s.lastError) : null,
      s.demo ? el('span', { class: 'muted small' }, 'בהדגמה אין חיבור ל־Google: הקישור לא נפתח, אבל התצוגה המקדימה מראה מה ייכתב.') : null),
    el('div', { class: 'row-actions' },
      el('a', { class: 'btn btn-secondary btn-sm', href: s.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), el('span', { class: 'btn-label' }, 'פתיחה')),
      button('תצוגה מקדימה', () => previewSheet(s), { size: 'sm', variant: 'quiet', iconName: 'eye' }),
      L.canEdit && s.kind === 'dynamic' ? button('הגדרות', () => withParam('sheet', s.id, () => sheetDialog(L, data, s, reload)), { size: 'sm', variant: 'quiet', iconName: 'sliders' }) : null,
      button('שיתוף', async () => (await import('../export.mjs')).manageSheet(s.id), { size: 'sm', variant: 'quiet', iconName: 'users' }),
      button('עדכון עכשיו', () => act('/api/tracking/sheets/sync', s, 'הגיליון עודכן'), { size: 'sm', variant: 'quiet', iconName: 'refresh' }),
      L.canEdit ? button('', async () => {
        if (!(await confirmDialog({ title: 'הפסקת העדכון', message: `להפסיק לעדכן את "${s.title}"? הקובץ נשאר ב־Google Drive של ההנהלה, אבל המערכת לא תכתוב אליו יותר.`, confirmLabel: 'הפסקה', danger: true }))) return;
        act('/api/tracking/sheets/delete', s, 'הגיליון כבר לא מתעדכן');
      }, { size: 'sm', variant: 'quiet', iconName: 'trash', ariaLabel: 'הפסקת העדכון', title: 'הפסקת העדכון' }) : null));
  const canMake = L.canEdit && data.export;
  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הגיליון הקבוע')),
      el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } }, fixed ? el('ul', { class: 'trk-sheet-list' }, rowOf(fixed)) : [
        el('p', { class: 'muted', style: { margin: 0 } }, 'גיליון Google אחד לרשימה, עם כל התלמידים שבה: נוכחות היום, השבוע, 30 יום ומתחילת השנה, רצף חיסורים, ולשונית יומית של השבועיים האחרונים. מתעדכן לבד כמה דקות אחרי כל רישום.'),
        canMake ? button('יצירת הגיליון הקבוע', async () => { try { const r = await api('POST', '/api/tracking/sheets/create', { listId: L.id, kind: 'fixed' }); toast('הגיליון נוצר', { action: { label: 'פתיחה', onClick: () => window.open(r.sheet.url, '_blank', 'noopener') } }); reload(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { variant: 'primary', iconName: 'table' })
          : el('p', { class: 'muted small', style: { margin: 0 } }, 'יצירת גיליון דורשת הרשאת ייצוא ועריכה ברשימה.')])),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'גיליונות דינמיים'),
      canMake ? el('div', { class: 'card-actions' }, button('גיליון דינמי חדש', () => withParam('sheet', 'new', () => sheetDialog(L, data, null, reload)), { variant: 'primary', size: 'sm', iconName: 'plus' })) : null),
    el('div', { class: 'card-body' }, dyn.length ? el('ul', { class: 'trk-sheet-list' }, dyn.map(rowOf))
      : el('p', { class: 'muted', style: { margin: 0 } }, 'גיליון עם הגדרות משלו: רק חלק מהתלמידים (בחירה, או כלל מהסינון המתקדם, למשל "נוכחות השבוע מתחת ל־60%"), העמודות שתבחר, וכמה ימים בלשונית היומית. גם הוא מתעדכן לבד.'))));
}

async function previewSheet(s) {
  let r;
  try { r = await api('GET', `/api/tracking/sheets/preview?id=${encodeURIComponent(s.id)}`); } catch (e) { toast(e.message, { kind: 'error' }); return; }
  const d = dialog({ title: `תצוגה מקדימה: ${s.title}`, size: 'lg', body: r.rows.length ? el('div', { class: 'table-wrap trk-sheet-preview' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, r.header.map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, r.rows.map(row => el('tr', {}, row.map((c, i) => (i === 0 ? el('th', { scope: 'row' }, c) : el('td', {}, c))))))))
    : emptyState('table', 'אין תלמידים שמתאימים להגדרות', null), actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
}

async function sheetDialog(L, data, s, reload) {
  const set = s?.settings ?? { columns: [...DEFAULT_COLUMNS], days: 14, sort: 'name', students: null, filter: null };
  let mode = set.filter ? 'filter' : set.students ? 'pick' : 'all';
  const chosen = new Set(set.students ?? []);
  const cols = new Set(set.columns);
  const title = input({ maxlength: 150, value: s?.title ?? `${L.title}: גיליון דינמי`, 'aria-label': 'שם הגיליון' });
  const days = input({ type: 'number', min: 0, max: 60, value: set.days ?? 14, inputmode: 'numeric', style: { width: '90px' }, 'aria-label': 'ימים בלשונית היומית' });
  const sort = select([['name', 'לפי שם'], ['worst', 'החלשים קודם'], ['group', 'לפי קבוצה']], { value: set.sort ?? 'name', 'aria-label': 'מיון' });
  const since = input({ type: 'date', value: set.since ?? '', 'aria-label': 'מאז תאריך' });
  let builder = null;
  const whoHost = el('div', { style: { display: 'grid', gap: '10px' } });
  const colsHost = el('div', { class: 'cols-grid' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const drawCols = () => colsHost.replaceChildren(...SHEET_COLUMNS.map(([k, label]) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: cols.has(k), onchange: e => { if (e.target.checked) cols.add(k); else cols.delete(k); } }), label)));
  async function drawWho() {
    const parts = [el('div', { class: 'segmented', role: 'group', 'aria-label': 'אילו תלמידים' }, [['all', 'כל הרשימה'], ['pick', 'רק מי שאבחר'], ['filter', 'לפי כלל']].map(([k, t]) =>
      el('button', { type: 'button', 'aria-pressed': String(mode === k), onclick: () => { mode = k; drawWho(); } }, t)))];
    if (mode === 'pick') {
      parts.push(el('div', { class: 'selection-bar' }, el('span', { class: 'selection-count' }, `נבחרו ${chosen.size} מתוך ${data.members.length}`),
        button('בחר הכל', () => { for (const m of data.members) chosen.add(m.id); drawWho(); }, { variant: 'quiet', size: 'sm' }), button('נקה', () => { chosen.clear(); drawWho(); }, { variant: 'quiet', size: 'sm' })),
      el('div', { class: 'cols-grid' }, data.members.map(m => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: chosen.has(m.id), onchange: e => {
        if (e.target.checked) chosen.add(m.id); else chosen.delete(m.id);
        whoHost.querySelector('.selection-count').textContent = `נבחרו ${chosen.size} מתוך ${data.members.length}`;
      } }), m.name))));
    }
    if (mode === 'filter') {
      if (!builder) {
        const { filterBuilder, filterLookups } = await import('../filter-builder.mjs');
        builder = filterBuilder({ value: set.filter ?? { op: 'and', rules: [{ field: 'attendance', cmp: 'lt', value: 60, period: { kind: 'week' } }] }, lookups: await filterLookups(), counter: false });
      }
      parts.push(el('p', { class: 'muted small', style: { margin: 0 } }, 'הכלל נבדק מחדש בכל עדכון, רק על התלמידים שברשימה: מי שמתאים נכנס לגיליון, ומי שכבר לא מתאים יוצא ממנו.'), builder);
    }
    whoHost.replaceChildren(...parts);
  }
  drawCols(); await drawWho();
  const d = dialog({ title: s ? 'הגדרות הגיליון' : 'גיליון דינמי חדש', size: 'lg', body: el('div', { class: 'trk-form' },
    field('שם הגיליון', title, { required: true }),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'אילו תלמידים'), whoHost),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'עמודות בלשונית הסיכום'),
      el('div', { class: 'selection-bar' }, button('בחר הכל', () => { for (const [k] of SHEET_COLUMNS) cols.add(k); drawCols(); }, { variant: 'quiet', size: 'sm' }),
        button('נקה', () => { cols.clear(); drawCols(); }, { variant: 'quiet', size: 'sm' }), button('ברירת מחדל', () => { cols.clear(); DEFAULT_COLUMNS.forEach(k => cols.add(k)); drawCols(); }, { variant: 'quiet', size: 'sm' })), colsHost),
    el('div', { class: 'inline-row' }, field('ימים בלשונית היומית', days, { hint: '0 = בלי לשונית יומית' }), field('מיון', sort),
      field('מאז תאריך', since, { hint: 'לעמודות "מאז תאריך" ו"לפי סדר מאז תאריך"' })), err),
  actions: [button(s ? 'שמירה' : 'יצירה', async () => {
    err.textContent = '';
    if (mode === 'pick' && !chosen.size) { err.textContent = 'לא נבחרו תלמידים.'; return; }
    if (mode === 'filter' && !builder?.value) { err.textContent = 'צריך לבחור לפחות כלל אחד.'; return; }
    if ((cols.has('since') || cols.has('sinceSedarim')) && !since.value) { err.textContent = 'לעמודות "מאז תאריך" צריך לבחור תאריך.'; return; }
    const settings = { columns: [...cols], days: Number(days.value), sort: sort.value, students: mode === 'pick' ? [...chosen] : null, filter: mode === 'filter' ? builder.value : null, since: since.value || null };
    try {
      const r = s ? await api('POST', '/api/tracking/sheets/update', { id: s.id, title: title.value, settings }) : await api('POST', '/api/tracking/sheets/create', { listId: L.id, kind: 'dynamic', title: title.value, settings });
      d.close(); toast(s ? (r.warning ? `נשמר. ${r.warning}` : 'נשמר והגיליון עודכן') : 'הגיליון נוצר'); reload();
    } catch (e) { err.textContent = e.message; }
  }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  d.root.addEventListener('close', () => setParams({ sheet: null }));
  return d;
}

// ===== מה נשלח =====
function historyTab(body, data) {
  body.append(el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הודעות שנשלחו')),
    el('div', { class: 'card-body' }, data.sent.length ? el('ul', { class: 'trk-sent' }, data.sent.map(x => el('li', { class: 'trk-sent-item' }, el('details', {},
      el('summary', {}, el('strong', {}, x.title), el('span', { class: 'muted small' }, [hebrewDateTime(x.deliverAt), x.held ? 'נשלח אחרי שבת / יום טוב' : null, ['במערכת', ...x.channels.map(c => CHANNEL_LABEL[c])].join(', '), x.userName ? `אל ${x.userName}` : null, x.manual ? 'נשלח ידנית' : null].filter(Boolean).join(' · '))),
      el('pre', { class: 'trk-body', dir: 'auto' }, x.body)))))
      : el('p', { class: 'muted', style: { margin: 0 } }, 'עוד לא נשלחו הודעות על הרשימה הזו. ההודעות מההתראות, ומ"שלח לי סיכום", יופיעו כאן.'))));
}

