// יומן: התזכורות שלי, משימות (שלי ושהטלתי על אחרים), אישורים וחופשות, בתאריכים עבריים. חודש, שבוע או רשימה; עובד גם בטלפון.
// לשוניות: יומן · משימות · התראות קבועות ודוח בוקר. כל מצב נשמר בכתובת (?tab=&view=&date=), והבחירות הקבועות נשמרות למשתמש.
import { el, api, load, icon, button, field, input, select, dialog, toast, emptyState, tabs, hebrewDate, hebrewMonth, hebrewParts, gematria, todayIso, addDays, weekdayIndex, weekRange,
  WEEKDAY_LETTERS, loadPref, savePref, confirmDialog, REASONS, hebrewDatePicker } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { param, setParams, href } from '../nav.mjs';
import { openReminderDialog, openItem, alertRow, whenLabel, nyDay, nyTime, contextLabel, CHANNEL_LABEL, STATUS_LABEL, refreshBell } from '../reminders.mjs';

const VIEWS = [['month', 'חודש'], ['week', 'שבוע'], ['agenda', 'רשימה']];
const LAYERS = [['reminder', 'תזכורות'], ['task', 'משימות'], ['approvals', 'אישורים'], ['vacations', 'חופשות'], ['done', 'גם מה שטופל']];
const LAYER_DEFAULT = { reminder: true, task: true, approvals: false, vacations: true, done: false };
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export function render() {
  const narrow = innerWidth < 700;
  const st = {
    tab: ['cal', 'tasks', 'alerts'].includes(param('tab')) ? param('tab') : 'cal',
    view: VIEWS.some(v => v[0] === param('view')) ? param('view') : loadPref('calView', narrow ? 'agenda' : 'month'),
    date: /^\d{4}-\d{2}-\d{2}$/.test(param('date') ?? '') ? param('date') : todayIso(),
    day: null,
    layers: { ...LAYER_DEFAULT, ...(loadPref('calLayers', {}) ?? {}) },
  };
  return screen('יומן', async () => {
    const body = el('div', { class: 'cal-body' });
    // the tabs are drawn again on every switch (the selected one changes)
    const tabsEl = () => tabs([['cal', 'יומן'], ['tasks', 'משימות'], ['alerts', 'התראות ודוח בוקר']], st.tab, key => {
      st.tab = key; setParams({ tab: key === 'cal' ? null : key }); page.querySelector('[role=tablist]').replaceWith(tabsEl()); draw();
    });
    const page = el('div', { class: 'page cal-page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'יומן'), el('p', { class: 'page-sub' }, 'תזכורות, משימות, אישורים וחופשות')),
        el('div', { class: 'page-actions' },
          button('תזכורת', () => openReminderDialog(null, { date: st.day ?? undefined, onSaved: draw }), { variant: 'primary', iconName: 'bell' }),
          button('משימה', () => openReminderDialog(null, { kind: 'task', date: st.day ?? undefined, onSaved: draw }), { iconName: 'checkCircle' }))),
      tabsEl(),
      body);

    async function draw() {
      refreshBell();
      if (st.tab === 'tasks') return drawTasks(body, draw);
      if (st.tab === 'alerts') return drawAlerts(body);
      return drawCalendar(body, st, draw);
    }
    await draw();
    const openId = param('item');
    if (openId && !ctx.refreshing) openItem(openId, { onChange: draw });
    return page;
  });
}

// ===== יומן =====
/** "מעבר לתאריך": בחירה בלוח העברי, או הקלדה של תאריך לועזי. שני השדות מתעדכנים זה מזה. */
function openGoTo(current, onGo) {
  const valid = v => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
  let chosen = valid(current) ? current : todayIso();
  const greg = input({ type: 'date', value: chosen, 'aria-label': 'תאריך לועזי', dir: 'ltr', class: 'input cal-goto-greg' });
  const heb = hebrewDatePicker({ value: chosen, label: 'תאריך עברי', onChange: iso => { if (iso) { chosen = iso; greg.value = iso; show(); } } });
  const preview = el('p', { class: 'cal-goto-preview', 'aria-live': 'polite' });
  const show = () => { preview.textContent = hebrewDate(chosen, { weekday: true }); };
  greg.addEventListener('input', () => { if (valid(greg.value)) { chosen = greg.value; heb.value = chosen; show(); } });
  greg.addEventListener('keydown', e => { if (e.key === 'Enter' && valid(greg.value)) { e.preventDefault(); d.close(); onGo(greg.value); } });
  show();
  const d = dialog({ title: 'מעבר לתאריך', size: 'sm', body: el('div', { class: 'cal-goto' },
    field('תאריך עברי', heb), field('או תאריך לועזי', greg), preview),
  actions: [button('מעבר', () => { d.close(); onGo(chosen); }, { variant: 'primary', iconName: 'calendar' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

function rangeOf(st) {
  if (st.view === 'month') { const m = hebrewMonth(st.date); return { from: m.days[0], to: m.days.at(-1), title: m.title, prev: m.prev, next: m.next }; }
  if (st.view === 'week') { const [a, b] = weekRange(st.date); return { from: a, to: b, title: `${hebrewDate(a, { style: 'short' })} – ${hebrewDate(b)}`, prev: addDays(a, -7), next: addDays(a, 7) }; }
  return { from: st.date, to: addDays(st.date, 30), title: `מ${hebrewDate(st.date, { style: 'short' })}, 30 יום`, prev: addDays(st.date, -30), next: addDays(st.date, 30) };
}

/** כל מה שמוצג ביום: תזכורות ומשימות לפי המועד, אישורים וחופשות לפי הטווח */
function entriesByDay(data, st, from, to) {
  const by = new Map();
  const put = (day, e) => { if (day < from || day > to) return; if (!by.has(day)) by.set(day, []); by.get(day).push(e); };
  for (const it of data.items) {
    if (!it.dueAt || !st.layers[it.kind === 'task' ? 'task' : 'reminder']) continue;
    if (!st.layers.done && (it.status === 'done' || it.status === 'cancelled')) continue;
    put(nyDay(it.dueAt), { type: 'item', item: it, at: it.allDay ? '' : nyTime(it.dueAt) });
  }
  if (st.layers.approvals) for (const a of data.approvals) for (let d = a.startsOn < from ? from : a.startsOn; d <= a.endsOn && d <= to; d = addDays(d, 1)) put(d, { type: 'approval', approval: a });
  if (st.layers.vacations) for (const v of data.vacations) for (let d = v.startsOn < from ? from : v.startsOn; d <= v.endsOn && d <= to; d = addDays(d, 1)) put(d, { type: 'vacation', vacation: v });
  for (const list of by.values()) list.sort((a, b) => (a.type === 'vacation' ? -1 : b.type === 'vacation' ? 1 : a.type === 'approval' ? 1 : b.type === 'approval' ? -1 : String(a.at).localeCompare(String(b.at))));
  return by;
}

function chip(e, onChange, { compact = false } = {}) {
  if (e.type === 'vacation') return el('span', { class: 'cal-e e-vacation', title: e.vacation.name }, icon('calendar', { size: 13 }), compact ? null : el('span', {}, e.vacation.name));
  if (e.type === 'approval') {
    const a = e.approval;
    const names = a.students.map(s => s.name);
    const text = `${REASONS[a.reason] ?? 'אישור'}: ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` ועוד ${names.length - 2}` : ''}`;
    return el('a', { class: 'cal-e e-approval', href: a.students.length === 1 ? href(`/student/${encodeURIComponent(a.students[0].id)}/approvals`) : href('/approvals', { day: a.startsOn }), title: text },
      icon('file', { size: 13 }), compact ? null : el('span', {}, text));
  }
  const it = e.item;
  const doneCls = it.status === 'done' || it.status === 'cancelled' ? ' done' : '';
  return el('button', { type: 'button', class: `cal-e e-${it.kind}${doneCls}${it.alert ? ' due' : ''}`, title: `${it.title}${it.kind === 'task' && !it.mine ? ` · אצל ${it.userName}` : ''}`,
    onclick: ev => { ev.stopPropagation(); openItem(it, { onChange }); } },
  icon(it.kind === 'task' ? 'checkCircle' : 'bell', { size: 13 }), compact ? null : el('span', {}, e.at ? `${e.at} ` : '', it.title));
}

async function drawCalendar(host, st, redraw) {
  const r = rangeOf(st);
  const url = `/api/reminders/calendar?from=${r.from}&to=${r.to}${st.layers.approvals ? '' : '&approvals=0'}${st.layers.done ? '&done=1' : ''}`;
  let data;
  try { data = await load(url, { onFresh: () => redraw() }); } catch (e) { host.replaceChildren(el('div', { class: 'card' }, emptyState('alert', 'היומן לא נטען', e.message))); return; }
  const go = date => { st.date = date; st.day = null; setParams({ date: date === todayIso() ? null : date }); redraw(); };
  // מעבר לתאריך: התאריך שנבחר מסומן (בתצוגת חודש נפתח היום שלו)
  const jump = date => { st.date = date; st.day = date; setParams({ date: date === todayIso() ? null : date }); redraw(); };
  const toolbar = el('div', { class: 'cal-toolbar' },
    el('div', { class: 'cal-nav' },
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הקודם', title: 'הקודם', onclick: () => go(r.prev) }, icon('chevronRight')),
      button('היום', () => go(todayIso()), { size: 'sm' }),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הבא', title: 'הבא', onclick: () => go(r.next) }, icon('chevronLeft')),
      button('תאריך', () => openGoTo(st.day ?? st.date, jump), { size: 'sm', variant: 'quiet', iconName: 'calendar', ariaLabel: 'מעבר לתאריך (עברי או לועזי)', title: 'מעבר לתאריך: עברי או לועזי' }),
      el('h2', { class: 'cal-range', 'aria-live': 'polite' }, r.title)),
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' }, VIEWS.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(st.view === k),
      onclick: () => { st.view = k; savePref('calView', k); setParams({ view: k }); redraw(); } }, label))),
    el('div', { class: 'chips cal-layers', role: 'group', 'aria-label': 'מה להציג' }, LAYERS.filter(([k]) => k !== 'approvals' || ctx.can('students.view_full')).map(([k, label]) =>
      el('button', { type: 'button', class: `chip chip-sm layer-${k}`, 'aria-pressed': String(!!st.layers[k]), onclick: () => { st.layers[k] = !st.layers[k]; savePref('calLayers', st.layers); redraw(); } }, label))));
  const by = entriesByDay(data, st, r.from, r.to);
  const today = todayIso();
  const overdue = data.items.filter(it => it.dueAt && nyDay(it.dueAt) < (st.view === 'agenda' ? st.date : r.from) && (it.status === 'open' || it.status === 'doing') && st.layers[it.kind === 'task' ? 'task' : 'reminder']);
  const undated = data.items.filter(it => !it.dueAt && it.kind === 'task' && st.layers.task && (st.layers.done || it.status === 'open' || it.status === 'doing'));
  const side = [];
  if (overdue.length) side.push(listCard('באיחור', overdue, redraw, 'alert'));
  if (undated.length) side.push(listCard('משימות בלי מועד', undated, redraw, 'checkCircle'));

  let main;
  if (st.view === 'month') {
    const m = hebrewMonth(st.date);
    const dayPanel = el('div', { class: 'cal-daypanel' });
    const showDay = d => {
      st.day = d;
      for (const b of grid.querySelectorAll('.cal-cell')) b.classList.toggle('selected', b.dataset.iso === d);
      const list = by.get(d) ?? [];
      dayPanel.replaceChildren(el('div', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, hebrewDate(d, { weekday: true })),
        el('div', { class: 'card-actions' }, button('תזכורת', () => openReminderDialog(null, { date: d, onSaved: redraw }), { size: 'sm', iconName: 'bell' }),
          button('משימה', () => openReminderDialog(null, { kind: 'task', date: d, onSaved: redraw }), { size: 'sm', iconName: 'checkCircle', variant: 'quiet' }))),
      el('div', { class: 'card-body' }, list.length ? el('ul', { class: 'cal-daylist' }, list.map(e => el('li', {}, chip(e, redraw)))) : el('p', { class: 'muted', style: { margin: 0 } }, 'אין כלום ביום הזה.'))));
    };
    const cells = [];
    for (let i = 0; i < weekdayIndex(m.days[0]); i++) cells.push(el('span', { class: 'cal-cell pad', 'aria-hidden': 'true' }));
    for (const d of m.days) {
      const list = by.get(d) ?? [];
      const shown = list.slice(0, 3);
      cells.push(el('div', { class: `cal-cell${d === today ? ' today' : ''}${weekdayIndex(d) === 6 ? ' shabbat' : ''}`, 'data-iso': d, role: 'button', tabindex: '0', 'aria-label': `${hebrewDate(d, { weekday: true })}${list.length ? `: ${list.length} פריטים` : ''}`,
        onclick: () => showDay(d), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDay(d); } } },
      el('span', { class: 'cal-num' }, el('strong', {}, gematria(hebrewParts(d).day)), el('small', { class: 'muted' }, String(new Date(`${d}T12:00:00Z`).getUTCDate()))),
      el('div', { class: 'cal-es' }, shown.map(e => chip(e, redraw)), list.length > 3 ? el('span', { class: 'cal-more muted' }, `+${list.length - 3}`) : null),
      list.length ? el('span', { class: 'cal-dots', 'aria-hidden': 'true' }, list.slice(0, 4).map(e => el('i', { class: `dot-${e.type === 'item' ? e.item.kind : e.type}` }))) : null));
    }
    const grid = el('div', { class: 'cal-month' }, cells);
    main = el('div', { class: 'card cal-card' }, el('div', { class: 'cal-weekhead', 'aria-hidden': 'true' }, WEEKDAY_LETTERS.map(w => el('span', {}, w))), grid);
    host.replaceChildren(toolbar, main, dayPanel, ...side);
    showDay(st.day && m.days.includes(st.day) ? st.day : m.days.includes(today) ? today : m.days[0]);
    return;
  }
  if (st.view === 'week') {
    const [a] = weekRange(st.date);
    main = el('div', { class: 'cal-week' }, Array.from({ length: 7 }, (_, i) => {
      const d = addDays(a, i);
      const list = by.get(d) ?? [];
      return el('section', { class: `card cal-wday${d === today ? ' today' : ''}${i === 6 ? ' shabbat' : ''}` },
        el('header', { class: 'cal-wday-head' }, el('strong', {}, `${DAYS[i]}`), el('span', { class: 'muted' }, hebrewDate(d, { style: 'short' })),
          el('button', { type: 'button', class: 'icon-btn cal-add', 'aria-label': `תזכורת ל${hebrewDate(d, { weekday: true })}`, title: 'תזכורת ליום הזה', onclick: () => openReminderDialog(null, { date: d, onSaved: redraw }) }, icon('plus', { size: 18 }))),
        list.length ? el('ul', { class: 'cal-daylist' }, list.map(e => el('li', {}, chip(e, redraw)))) : el('p', { class: 'muted cal-none' }, '—'));
    }));
    host.replaceChildren(toolbar, ...side, main);
    return;
  }
  // רשימה: יום אחרי יום
  const days = [...by.keys()].sort();
  main = days.length ? el('div', { class: 'cal-agenda' }, days.map(d => el('section', { class: `card cal-aday${d === today ? ' today' : ''}` },
    el('header', { class: 'cal-wday-head' }, el('strong', {}, d === today ? 'היום' : d === addDays(today, 1) ? 'מחר' : DAYS[weekdayIndex(d)]), el('span', { class: 'muted' }, hebrewDate(d))),
    el('ul', { class: 'cal-daylist' }, by.get(d).map(e => el('li', {}, chip(e, redraw)))))))
    : el('div', { class: 'card' }, emptyState('calendar', 'אין כלום בתקופה הזו', 'אפשר לקבוע תזכורת או משימה בכפתורים למעלה, או מכל מסך במערכת (כפתור "תזכורת").'));
  host.replaceChildren(toolbar, ...side, main);
}

function listCard(title, items, redraw, ic) {
  return el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, icon(ic, { size: 18 }), ' ', title, el('span', { class: 'muted' }, ` (${items.length})`))),
    el('div', { class: 'card-body' }, el('ul', { class: 'rm-list' }, items.map(it => alertRow(it, redraw)))));
}

// ===== משימות =====
async function drawTasks(host, redraw) {
  const all = !!loadPref('tasksAll', false);
  let data;
  try { data = await api('GET', `/api/reminders${all ? '?all=1' : ''}`); } catch (e) { host.replaceChildren(el('div', { class: 'card' }, emptyState('alert', 'המשימות לא נטענו', e.message))); return; }
  const tasks = data.items.filter(x => x.kind === 'task');
  const mine = tasks.filter(x => x.mine), given = tasks.filter(x => !x.mine);
  const statusSel = it => select(Object.entries(STATUS_LABEL).filter(([k]) => k !== 'cancelled'), { value: it.status, class: 'input input-sm', 'aria-label': `מצב: ${it.title}`,
    onchange: async e => { try { await api('POST', '/api/reminders/status', { id: it.id, status: e.target.value }); toast('המצב עודכן'); redraw(); } catch (err) { toast(err.message, { kind: 'error' }); } } });
  const table = (list, who) => list.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data tasks-table' },
    el('thead', {}, el('tr', {}, ['', 'משימה', 'עד', who, 'קשור ל', 'מצב'].map(h => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, list.map(it => el('tr', { class: it.status === 'done' ? 'row-muted' : '' },
      el('td', { class: 'check-col' }, el('input', { type: 'checkbox', checked: it.status === 'done', 'aria-label': `בוצעה: ${it.title}`,
        onchange: async e => { try { await api('POST', '/api/reminders/status', { id: it.id, status: e.target.checked ? 'done' : 'open' }); redraw(); } catch (err) { toast(err.message, { kind: 'error' }); } } })),
      el('td', {}, el('button', { type: 'button', class: 'link-btn', onclick: () => openItem(it, { onChange: redraw }) }, it.title), it.note ? el('div', { class: 'muted small' }, it.note) : null),
      el('td', { class: it.dueAt && new Date(it.dueAt) < new Date() && it.status !== 'done' ? 'late-text' : '' }, whenLabel(it)),
      el('td', {}, who === 'אצל' ? it.userName ?? '' : it.createdBy === ctx.me.id ? 'אני' : it.createdByName ?? ''),
      el('td', {}, contextLabel(it.context, it) ? el('a', { href: it.link }, contextLabel(it.context, it)) : ''),
      el('td', {}, statusSel(it))))))) : el('p', { class: 'muted', style: { margin: 0 } }, 'אין משימות.');
  host.replaceChildren(
    el('div', { class: 'cal-toolbar' }, el('div', { class: 'segmented', role: 'group', 'aria-label': 'אילו משימות' }, [[false, 'פתוחות'], [true, 'הכל, כולל מה שבוצע']].map(([v, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(all === v), onclick: () => { savePref('tasksAll', v); redraw(); } }, label)))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, `המשימות שלי (${mine.length})`),
      el('div', { class: 'card-actions' }, button('משימה חדשה', () => openReminderDialog(null, { kind: 'task', onSaved: redraw }), { size: 'sm', iconName: 'plus' }))), el('div', { class: 'card-body' }, table(mine, 'מאת'))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, `משימות שהטלתי על אחרים (${given.length})`)), el('div', { class: 'card-body' }, table(given, 'אצל'))));
}

// ===== התראות קבועות ודוח בוקר =====
const SCHEDULE_TEXT = s => (s.every === 'weekly' ? `כל שבוע: נבדק בשבת, נשלח ביום ראשון ב־${s.time}` : `כל יום ב־${s.time}${s.days.length < 7 ? ` (${s.days.map(d => WEEKDAY_LETTERS[d]).join(' ')})` : ''}`);

function channelsEditor(initial, initialTargets, my) {
  const chans = new Set(initial ?? []);
  const addr = Object.fromEntries(Object.keys(CHANNEL_LABEL).map(k => [k, input({ type: 'text', dir: 'ltr', value: initialTargets?.[k]?.join(', ') ?? (k === 'email' ? my.email : my.phone) ?? '', 'aria-label': `${CHANNEL_LABEL[k]} אל` })]));
  const rows = el('div', { style: { display: 'grid', gap: '8px' } });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'ערוצים (אפשר כמה)' });
  const draw = () => {
    chips.replaceChildren(el('span', { class: 'chip', 'aria-pressed': 'true' }, 'במערכת'), ...Object.entries(CHANNEL_LABEL).map(([k, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(chans.has(k)),
      onclick: () => { if (chans.has(k)) chans.delete(k); else chans.add(k); draw(); } }, label)));
    rows.replaceChildren(...[...chans].map(k => field(`${CHANNEL_LABEL[k]} אל`, addr[k], { hint: 'אפשר כמה, מופרדים בפסיק' })));
  };
  draw();
  return { node: el('div', { style: { display: 'grid', gap: '8px' } }, chips, rows), value: () => ({ channels: [...chans], targets: Object.fromEntries([...chans].map(k => [k, addr[k].value.split(/[,;\s]+/).filter(Boolean)])) }) };
}

function scheduleEditor(initial = { every: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5] }, { allowWeekly = true } = {}) {
  let every = initial.every ?? 'daily';
  const days = new Set(initial.days ?? [0, 1, 2, 3, 4, 5]);
  const time = input({ type: 'time', value: initial.time ?? '08:00', 'aria-label': 'שעה' });
  const host = el('div', { class: 'sched-editor', style: { display: 'grid', gap: '10px' } });
  const draw = () => {
    host.replaceChildren(...[
      allowWeekly ? el('div', { class: 'segmented', role: 'group', 'aria-label': 'תדירות' }, [['daily', 'כל יום'], ['weekly', 'כל שבוע']].map(([k, label]) =>
        el('button', { type: 'button', 'aria-pressed': String(every === k), onclick: () => { every = k; draw(); } }, label))) : null,
      every === 'daily' ? el('div', { class: 'chips', role: 'group', 'aria-label': 'באילו ימים' }, DAYS.map((name, i) => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(days.has(i)),
        onclick: () => { if (days.has(i)) days.delete(i); else days.add(i); draw(); } }, name))) : null,
      field(every === 'weekly' ? 'שעת המשלוח ביום ראשון' : 'שעה', time, { hint: every === 'weekly' ? 'הבדיקה השבועית רצה בשבת בלילה, כשאף אחד לא עובד, והתוצאה נשלחת ביום ראשון בשעה הזו.' : 'שעון ניו יורק' })].filter(Boolean));
  };
  draw();
  return { node: host, value: () => ({ every, time: time.value || '08:00', days: [...days].sort() }) };
}

async function drawAlerts(host) {
  let data, lookups = null;
  try { data = await api('GET', '/api/reminders/rules'); } catch (e) { host.replaceChildren(el('div', { class: 'card' }, emptyState('alert', 'לא נטען', e.message))); return; }
  const my = { email: data.myEmail, phone: data.myPhone };
  const redraw = () => drawAlerts(host);
  const morning = data.rules.find(r => r.kind === 'morning');
  const rules = data.rules.filter(r => r.kind === 'filter');

  // דוח בוקר
  const on = el('input', { type: 'checkbox', checked: morning ? morning.active : false });
  const sched = scheduleEditor(morning?.schedule ?? { every: 'daily', time: '07:30', days: [0, 1, 2, 3, 4, 5] }, { allowWeekly: false });
  const sections = { absences: 'היעדרויות של התלמידים שלי (אתמול והיום)', tasks: 'המשימות הפתוחות שלי', reminders: 'התזכורות של היום', attention: '"דורש טיפול" לפי הכללים שלי בלוח הבקרה' };
  const secBoxes = Object.fromEntries(Object.keys(sections).map(k => [k, el('input', { type: 'checkbox', checked: morning?.options?.sections?.[k] !== false })]));
  const chans = channelsEditor(morning?.channels ?? ['email'], morning?.targets, my);
  const preview = el('pre', { class: 'rm-body', dir: 'auto', hidden: true });
  const morningOpts = () => ({ sections: Object.fromEntries(Object.entries(secBoxes).map(([k, b]) => [k, b.checked])) });
  const morningCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, icon('clock', { size: 18 }), ' דוח הבוקר האישי')),
    el('div', { class: 'card-body', style: { display: 'grid', gap: '14px' } },
      el('label', { class: 'check' }, on, el('strong', {}, 'לשלוח לי כל בוקר דוח קצר')),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי'), sched.node),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'מה בדוח'), el('div', { style: { display: 'grid' } }, Object.entries(sections).map(([k, label]) => el('label', { class: 'check' }, secBoxes[k], label)))),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'איך'), chans.node),
      preview,
      el('div', { class: 'row-actions' },
        button('שמירה', async () => {
          try { await api('POST', '/api/reminders/rules', { kind: 'morning', title: 'דוח בוקר', active: on.checked, schedule: sched.value(), options: morningOpts(), ...chans.value() }); toast(on.checked ? 'דוח הבוקר נשמר' : 'נשמר (כבוי)'); redraw(); }
          catch (e) { toast(e.message, { kind: 'error' }); }
        }, { variant: 'primary', iconName: 'check' }),
        button('תצוגה מקדימה', async () => {
          try { preview.textContent = (await api('GET', `/api/reminders/morning/preview?options=${encodeURIComponent(JSON.stringify(morningOpts()))}`)).text; preview.hidden = false; } catch (e) { toast(e.message, { kind: 'error' }); }
        }, { iconName: 'eye' }),
        morning ? button('שלח לי עכשיו', async () => { try { await api('POST', '/api/reminders/rules/run', { id: morning.id }); toast('הדוח נשלח'); refreshBell(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { variant: 'quiet', iconName: 'send' }) : null)));

  // התראות לפי סינון
  const ruleRow = r => el('li', { class: 'rule-row' },
    el('div', { class: 'rule-main' }, el('strong', {}, r.title), r.active ? null : el('span', { class: 'tag' }, 'כבויה'),
      el('span', { class: 'muted' }, r.filterText ?? ''), el('span', { class: 'muted small' }, `${SCHEDULE_TEXT(r.schedule)} · ${['במערכת', ...r.channels.map(c => CHANNEL_LABEL[c])].join(', ')}${r.options?.onlyNew ? ' · רק תלמידים חדשים' : ''}`)),
    el('div', { class: 'row-actions' },
      button('עריכה', async () => { lookups ??= await (await import('../filter-builder.mjs')).filterLookups(); ruleDialog(r, lookups, my, redraw); }, { size: 'sm', variant: 'quiet', iconName: 'edit' }),
      button('שלח עכשיו', async () => { try { await api('POST', '/api/reminders/rules/run', { id: r.id }); toast('נשלח'); refreshBell(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'send' }),
      button('מחיקה', async () => {
        if (!(await confirmDialog({ title: 'מחיקת התראה', message: `למחוק את "${r.title}"?`, confirmLabel: 'מחיקה', danger: true }))) return;
        try { await api('POST', '/api/reminders/rules/delete', { id: r.id }); redraw(); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { size: 'sm', variant: 'quiet', iconName: 'trash' })));
  const rulesCard = ctx.can('students.view_full') ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, icon('filter', { size: 18 }), ' הודע לי על תלמידים ש…'),
    el('div', { class: 'card-actions' }, button('התראה חדשה', async () => { lookups ??= await (await import('../filter-builder.mjs')).filterLookups(); ruleDialog(null, lookups, my, redraw); }, { size: 'sm', iconName: 'plus', variant: 'primary' }))),
  el('div', { class: 'card-body' }, rules.length ? el('ul', { class: 'rule-list' }, rules.map(ruleRow))
    : el('p', { class: 'muted', style: { margin: 0 } }, 'למשל: "תלמידים שלא נכחו אתמול באף סדר", או "נוכחות השבוע מתחת ל־60%". ההתראה נבדקת בזמן שתבחר, ומגיעה במערכת ובערוצים שתבחר.'))) : null;
  host.replaceChildren(...[morningCard, rulesCard].filter(Boolean));
}

async function ruleDialog(rule, lookups, my, onSaved) {
  const { filterBuilder } = await import('../filter-builder.mjs');
  const title = input({ maxlength: 120, value: rule?.title ?? '', placeholder: 'למשל: נוכחות נמוכה השבוע' });
  const builder = filterBuilder({ value: rule?.filter ?? { op: 'and', rules: [{ field: 'absentToday', value: true }] }, lookups });
  const sched = scheduleEditor(rule?.schedule ?? { every: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5] });
  const onlyNew = el('input', { type: 'checkbox', checked: !!rule?.options?.onlyNew });
  const active = el('input', { type: 'checkbox', checked: rule ? rule.active : true });
  const chans = channelsEditor(rule?.channels ?? [], rule?.targets, my);
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: rule ? 'עריכת התראה' : 'התראה חדשה על תלמידים', size: 'lg', body: el('div', { style: { display: 'grid', gap: '14px' } },
    field('שם ההתראה', title, { required: true }),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'על אילו תלמידים'), builder),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי לבדוק'), sched.node, el('label', { class: 'check' }, onlyNew, 'להודיע רק על תלמידים שלא הופיעו בפעם הקודמת')),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'איך להודיע'), chans.node),
    el('label', { class: 'check' }, active, 'ההתראה פעילה'), err),
  actions: [button('שמירה', async () => {
    err.textContent = '';
    if (!builder.value) { err.textContent = 'צריך לבחור לפחות כלל אחד.'; return; }
    try {
      await api('POST', '/api/reminders/rules', { id: rule?.id, kind: 'filter', title: title.value || 'התראה', filter: builder.value, schedule: sched.value(), options: { onlyNew: onlyNew.checked }, active: active.checked, ...chans.value() });
      d.close(); toast('ההתראה נשמרה'); onSaved();
    } catch (e) { err.textContent = e.message; }
  }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}
