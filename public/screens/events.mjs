// אסיפות ומבחנים. כתובות: /events?when=past&kind=exam · /events/new?kind=exam · /events/<מזהה>/<attendance|grades|invitees> · /events/<מזהה>/edit
// השרת: src/events.mjs. רישום הנוכחות כאן נפרד מהסדרים ואינו משנה את אחוזי הנוכחות.
import { el, api, load, icon, button, field, input, select, textarea, toast, dialog, confirmDialog, emptyState, avatar, hebrewDatePicker, hebrewDate, todayIso,
  fileToDataUrl, fileSize, menuButton, tabs, selectionBar, pageHeader } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { go, href, param, setParams } from '../nav.mjs';
import { nameMatches } from '../names.mjs';
import { PERIODS } from '../filter-core.mjs';
import { setSmsPreset } from '../sms-preset.mjs';
import { withRecent, rememberRecent } from '../recent-values.mjs';
import { gradesGrid } from './grades-grid.mjs';

const KIND = { meeting: 'אסיפה', exam: 'מבחן' };
const MARKS = [['present', 'נוכח', 'check'], ['late', 'איחור', 'clock'], ['absent', 'חסר', 'x']];
const MAX_SCAN = 15_000_000;

/** הסגנון של המסך בקובץ נפרד (public/events.css), נטען פעם אחת */
export function ensureEventStyles() {
  if (document.getElementById('events-css')) return;
  document.head.append(el('link', { id: 'events-css', rel: 'stylesheet', href: '/events.css' }));
}

export function render([id, sub] = []) {
  ensureEventStyles();
  if (!id) return listScreen();
  if (id === 'new') return formScreen(null);
  if (sub === 'edit') return formScreen(id);
  return eventScreen(id, sub);
}

const whenText = ev => `${ev.hebrewDate}${ev.time ? ` · ${ev.time}${ev.endTime ? `–${ev.endTime}` : ''}` : ''}`;
const kindTag = ev => el('span', { class: `tag ev-kind ev-kind-${ev.kind}` }, KIND[ev.kind] ?? ev.kind);

/** מתי רושם רואה אסיפה או מבחן ורושם בהם נוכחות: ביום האירוע בלבד (ברירת מחדל), או גם למחרת */
async function registrarWindowDialog() {
  let cur;
  try { cur = await api('GET', '/api/events/settings'); } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const pick = select([['0', 'ביום האירוע בלבד (ברירת מחדל)'], ['1', 'ביום האירוע וגם למחרת']], { value: String(cur.registrarDaysAfter ?? 0), disabled: !cur.canEdit });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'רושמים באסיפות ובמבחנים', size: 'sm', body: el('div', { class: 'form-stack' },
    el('ul', { class: 'plain-list', style: { margin: 0, paddingInlineStart: '18px' } },
      el('li', {}, 'רושם רואה אסיפה או מבחן רק אם מוזמנים אליהם תלמידים מהקבוצות שלו.'),
      el('li', {}, 'הוא רואה ורושם רק את התלמידים שלו, בלי ההערות והסיכום של האירוע.'),
      el('li', {}, 'הרישום פתוח כל היום, כי אסיפות ומבחנים לא תמיד מתחילים בשעה קבועה.')),
    field('מתי רושם רואה את האירוע', pick, { hint: cur.canEdit ? 'משגיח, מנהל ואדמין רואים ורושמים תמיד.' : 'רק מי שמנהל את הגדרות המערכת יכול לשנות.' }), error),
    actions: [cur.canEdit ? button('שמירה', async () => {
      try { await api('POST', '/api/events/settings', { registrarDaysAfter: Number(pick.value) }); d.close(); toast('נשמר'); }
      catch (err) { error.textContent = err.message; }
    }, { variant: 'primary' }) : null, button('סגירה', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
}

// ===== רשימה =====
function listScreen() {
  return screen('אסיפות ומבחנים', async () => {
    const data = await load('/api/events');
    const t = data.today;
    let when = param('when') === 'past' ? 'past' : 'next';
    let kind = ['meeting', 'exam'].includes(param('kind')) ? param('kind') : '';
    const q = input({ type: 'search', placeholder: 'חיפוש לפי כותרת או מקום…', 'aria-label': 'חיפוש אסיפה או מבחן', value: param('q') ?? '' });
    const host = el('div', { class: 'ev-list', 'aria-live': 'polite' });
    const whenSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'מתי' });
    const kindSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סוג' });
    const seg = (node, items, current, onPick) => node.replaceChildren(...items.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(current === k), onclick: () => onPick(k) }, label)));
    const draw = () => {
      const term = q.value.trim();
      const pool = data.events.filter(e => (!kind || e.kind === kind) && (!term || `${e.title} ${e.place ?? ''}`.includes(term)));
      const next = pool.filter(e => e.date >= t).sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')));
      const past = pool.filter(e => e.date < t);
      seg(whenSeg, [['next', `הקרובים (${next.length})`], ['past', `שעברו (${past.length})`]], when, k => { when = k; setParams({ when: k === 'next' ? null : k }); draw(); });
      seg(kindSeg, [['', 'הכל'], ['meeting', 'אסיפות'], ['exam', 'מבחנים']], kind, k => { kind = k; setParams({ kind: k || null }); draw(); });
      const list = when === 'next' ? next : past;
      host.replaceChildren(...(list.length ? list.map(e => eventCard(e, t, data.canGrade && ctx.feature('grades_grid'))) : [emptyState('calendar', when === 'next' ? 'אין אסיפות או מבחנים קרובים' : 'אין אסיפות או מבחנים קודמים',
        data.canManage && when === 'next' ? 'אפשר ליצור אסיפה או מבחן בכפתורים למעלה.' : null)]));
    };
    let timer = null;
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { setParams({ q: q.value.trim() || null }); draw(); }, 200); });
    draw();
    return el('div', { class: 'page' },
      pageHeader('אסיפות ומבחנים', { subtitle: data.canManage ? 'מי מוזמן, מתי ואיפה, הודעה למוזמנים, רישום נוכחות, ובמבחן גם ציונים וסריקות.' : (data.limited ? 'כאן מופיעים האסיפות והמבחנים של היום שמוזמנים אליהם תלמידים מהקבוצות שלך. לחיצה פותחת את רשימת התלמידים שלך לרישום נוכחות.' : 'האסיפות והמבחנים הקרובים. לחיצה פותחת את רשימת המוזמנים לרישום נוכחות.'),
        actions: [
          data.canManage ? button('אסיפה חדשה', () => go('/events/new', { kind: 'meeting' }), { variant: 'primary', iconName: 'plus' }) : null,
          data.canManage ? button('מבחן חדש', () => go('/events/new', { kind: 'exam' }), { iconName: 'plus' }) : null,
          data.canGrade ? button('הזנת ציונים', () => pickExamForGrades(data.events, t), { iconName: 'edit', title: 'בחירת מבחן והזנת הציונים שלו' }) : null,
          data.canManage ? button('רושמים', () => registrarWindowDialog(), { variant: 'quiet', iconName: 'sliders', title: 'מתי רושם רואה אסיפה או מבחן ורושם בהם' }) : null].filter(Boolean) }),
      el('div', { class: 'toolbar ev-tools' }, whenSeg, kindSeg, el('div', { class: 'search' }, icon('search'), q)),
      host);
  });
}

/** "הזנת ציונים" מרשימת האירועים: בחירת מבחן (קודם אלה שעוד חסרים בהם ציונים) ומעבר לטבלת הציונים שלו */
function pickExamForGrades(events, today) {
  const exams = events.filter(e => e.kind === 'exam' && !e.cancelled).sort((a, b) => b.date.localeCompare(a.date));
  const ordered = [...exams.filter(e => e.date <= today && e.counts.graded < e.counts.invited), ...exams.filter(e => !(e.date <= today && e.counts.graded < e.counts.invited))];
  const d = dialog({ title: 'הזנת ציונים: איזה מבחן?', size: 'md', body: ordered.length ? el('ul', { class: 'ev-pick' }, ordered.map(e => el('li', {},
    el('a', { href: href(`/events/${encodeURIComponent(e.id)}/grades`), onclick: () => d.close() },
      el('strong', {}, e.title), el('span', { class: 'muted' }, ` · ${hebrewDate(e.date, { style: 'short' })}`),
      el('span', { class: `tag${e.counts.graded >= e.counts.invited ? ' ev-tag-present' : ''}` }, `${e.counts.graded} ציונים מתוך ${e.counts.invited}`))))) : emptyState('calendar', 'עוד אין מבחנים', ctx.can('events.manage') ? 'יוצרים מבחן בכפתור "מבחן חדש", ואז מזינים את הציונים.' : null),
  actions: [ctx.can('events.manage') ? button('מבחן חדש', () => { d.close(); go('/events/new', { kind: 'exam' }); }, { iconName: 'plus' }) : null, button('סגירה', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
}

function eventCard(e, today, canGrade = false) {
  const c = e.counts;
  const marked = c.present + c.late + c.absent;
  // מבחן שכבר התקיים, למי שמזין ציונים: הכרטיס פותח ישר את טבלת הציונים
  const toGrades = canGrade && e.kind === 'exam' && !e.cancelled && e.date <= today;
  return el('a', { class: `card ev-card${e.cancelled ? ' is-cancelled' : ''}${e.date === today ? ' is-today' : ''}`, href: href(`/events/${encodeURIComponent(e.id)}${toGrades ? '/grades' : ''}`) },
    el('div', { class: 'ev-card-date' }, el('strong', {}, hebrewDate(e.date, { style: 'short' })), el('span', {}, e.time ?? ''), e.date === today ? el('span', { class: 'tag ev-today' }, 'היום') : null),
    el('div', { class: 'ev-card-main' },
      el('div', { class: 'ev-card-title' }, kindTag(e), el('span', {}, e.title), e.cancelled ? el('span', { class: 'tag tag-internal' }, 'בוטל') : null),
      el('div', { class: 'muted ev-card-sub' }, [e.hebrewDate, e.place].filter(Boolean).join(' · ')),
      e.audienceText ? el('div', { class: 'muted ev-card-sub' }, `למי: ${e.audienceText}`) : null),
    el('div', { class: 'ev-card-counts' },
      el('span', {}, el('strong', {}, String(c.invited)), ' מוזמנים'),
      marked ? el('span', {}, el('strong', {}, String(c.present + c.late)), ' נכחו') : null,
      e.kind === 'exam' && c.graded && canGrade ? el('span', {}, el('strong', {}, String(c.graded)), ' ציונים') : null,
      toGrades ? el('span', { class: 'ev-grade-cue' }, icon('edit', { size: 14 }), c.graded >= c.invited ? 'הציונים' : 'הזנת ציונים') : null));
}

// ===== אירוע =====
// סימונים שנשלחו מהמכשיר הזה ועוד לא נראים בנתונים שהגיעו מהשרת (תשובה ישנה שהגיעה באמצע): מוצגים עד שהשרת מראה אותם, ולכל היותר דקה
const pending = new Map();
const pendingKey = (eventId, studentId) => `${eventId}|${studentId}`;
function applyPending(eventId, invitees) {
  const now = Date.now();
  for (const s of invitees) {
    const p = pending.get(pendingKey(eventId, s.id));
    if (!p) continue;
    if (now - p.at > 60_000 || (s.attendance ?? null) === p.status) pending.delete(pendingKey(eventId, s.id));
    else s.attendance = p.status;
  }
}

function eventScreen(id, subRaw) {
  return screen('אסיפה או מבחן', async () => {
    const data = await load(`/api/event?id=${encodeURIComponent(id)}`);
    const ev = data.event;
    applyPending(ev.id, data.invitees);
    ctx.setTitle(ev.title);
    const items = [['attendance', 'נוכחות'], data.canGrade ? ['grades', 'ציונים וסריקות'] : null, data.canManage ? ['invitees', 'מוזמנים'] : null].filter(Boolean);
    const sub = items.some(x => x[0] === subRaw) ? subRaw : 'attendance';
    const counters = el('div', { class: 'ev-counters', 'aria-live': 'polite' });
    const drawCounters = () => {
      const n = s => data.invitees.filter(x => x.attendance === s).length;
      const none = data.invitees.filter(x => !x.attendance).length;
      counters.replaceChildren(
        el('span', {}, el('strong', {}, String(data.invitees.length)), ' מוזמנים'),
        el('span', { class: 'c-present' }, el('strong', {}, String(n('present'))), ' נוכחים'),
        el('span', { class: 'c-late' }, el('strong', {}, String(n('late'))), ' איחור'),
        el('span', { class: 'c-absent' }, el('strong', {}, String(n('absent'))), ' חסרים'),
        el('span', { class: 'c-none' }, el('strong', {}, String(none)), ' טרם נרשמו'),
        ev.kind === 'exam' && data.canGrade ? el('span', {}, el('strong', {}, String(data.invitees.filter(x => x.grade != null).length)), ' ציונים') : '');
    };
    drawCounters();
    const actions = [];
    if (data.canGrade && sub !== 'grades') actions.push(button('הזנת ציונים', () => go(`/events/${encodeURIComponent(ev.id)}/grades`), { variant: 'primary', iconName: 'edit' }));
    if (data.canMessage && data.invitees.length) actions.push(button('הודעה למוזמנים', () => openMessageDialog(ev, data.invitees), { iconName: 'send' }));
    if (data.canManage) {
      actions.push(button('עריכה', () => go(`/events/${encodeURIComponent(ev.id)}/edit`), { iconName: 'edit' }));
      actions.push(menuButton('עוד', [
        [ev.cancelled ? 'החזרת האירוע (ביטול הביטול)' : 'ביטול האירוע', async () => {
          if (!ev.cancelled && !(await confirmDialog({ title: 'ביטול האירוע', message: 'האירוע יישאר ברשימה עם הסימון "בוטל", ולא יהיה אפשר לרשום בו נוכחות. אפשר להחזיר אותו בהמשך.', confirmLabel: 'ביטול האירוע' }))) return;
          try { await api('POST', '/api/events/cancel', { id: ev.id, cancelled: !ev.cancelled }); toast(ev.cancelled ? 'האירוע הוחזר' : 'האירוע בוטל'); ctx.softReload?.(); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, 'pause'],
        [ev.kind === 'exam' ? 'מחיקת המבחן' : 'מחיקת האירוע', async () => {
          const what = ev.kind === 'exam' ? 'המבחן' : 'האירוע';
          if (!(await confirmDialog({ title: `מחיקת ${what}`, message: `"${ev.title}" יימחק מהרשימות. הנוכחות והציונים שנרשמו בו לא יוצגו יותר, גם לא באזור האישי (הם נשמרים ביומן). סריקות שכבר נשמרו בתיקים האישיים נשארות שם, ונמחקות שם בנפרד.`, confirmLabel: 'מחיקה', danger: true }))) return;
          try { await api('POST', '/api/events/delete', { id: ev.id }); toast(`${what} נמחק`); go('/events'); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, 'trash'],
      ], { iconName: 'settings', variant: 'quiet' }));
    }
    const head = el('section', { class: `card ev-head${ev.cancelled ? ' is-cancelled' : ''}` }, el('div', { class: 'card-body' },
      el('div', { class: 'ev-head-top' },
        el('div', {},
          el('div', { class: 'ev-head-kind' }, kindTag(ev), ev.cancelled ? el('span', { class: 'tag tag-internal' }, 'בוטל') : null),
          el('h1', { class: 'page-title', tabindex: '-1' }, ev.title),
          el('p', { class: 'ev-when' }, icon('calendar', { size: 18 }), whenText(ev)),
          ev.place ? el('p', { class: 'ev-when' }, icon('home', { size: 18 }), ev.place) : null),
        actions.length ? el('div', { class: 'page-actions' }, actions) : null),
      ev.notes ? el('p', { class: 'ev-notes' }, ev.notes) : null,
      ev.audienceText ? el('p', { class: 'muted ev-audience' }, `למי: ${ev.audienceText}`) : null,
      counters));
    const body = el('div', { class: 'page', role: 'tabpanel' });
    const nav = items.length > 1 ? tabs(items, sub, key => go(`/events/${encodeURIComponent(ev.id)}/${key}`)) : null;
    const back = el('a', { href: '/events', class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'לכל האסיפות והמבחנים');
    if (sub === 'grades') { if (ctx.feature('grades_grid')) gradesGrid(body, data, { uploadScan, bulkScans, drawCounters }); else gradesTab(body, data); }
    else if (sub === 'invitees') inviteesTab(body, data);
    else attendanceTab(body, data, drawCounters);
    return el('div', { class: 'page' }, back, head, nav, body);
  });
}

// ----- נוכחות: רשימה מהירה לטאבלט ולטלפון -----
function attendanceTab(body, data, drawCounters) {
  const ev = data.event;
  let show = ['none', 'present', 'late', 'absent'].includes(param('show')) ? param('show') : 'all';
  const q = input({ type: 'search', placeholder: 'חיפוש תלמיד…', 'aria-label': 'חיפוש תלמיד', value: param('q') ?? '' });
  const list = el('div', { class: 'ev-rows', role: 'list' });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'הצגה' });
  const rows = new Map();
  const note = !data.canMark
    ? el('p', { class: 'field-hint ev-closed' }, icon('info', { size: 14 }), ev.cancelled ? ' האירוע בוטל, ולכן אי אפשר לרשום בו נוכחות.' : ' רישום הנוכחות לאירוע הזה סגור אצלך (אפשר ביום האירוע ולמחרת).')
    : el('p', { class: 'field-hint' }, 'הנוכחות כאן נפרדת מהסדרים ולא משנה את אחוזי הנוכחות. אפשר לרשום גם תלמידים מקבוצות אחרות, כל עוד הם מוזמנים.');

  async function mark(list2, status) {
    const before = list2.map(s => [s, s.attendance ?? null]);
    for (const s of list2) { s.attendance = status === 'clear' ? null : status; pending.set(pendingKey(ev.id, s.id), { status: s.attendance, at: Date.now() }); paintRow(s); }
    drawCounters(); drawChips();
    try {
      await api('POST', '/api/events/mark', list2.length === 1 ? { id: ev.id, studentId: list2[0].id, status } : { id: ev.id, marks: list2.map(s => ({ studentId: s.id, status })) });
    } catch (err) {
      for (const [s, was] of before) { s.attendance = was; pending.delete(pendingKey(ev.id, s.id)); paintRow(s); }
      drawCounters(); drawChips();
      toast(err.message, { kind: 'error', duration: 8000 });
    }
  }
  function paintRow(s) {
    const r = rows.get(s.id);
    if (!r) return;
    r.node.className = `ev-row${s.attendance ? ` is-${s.attendance}` : ''}`;
    for (const [k, b] of r.btns) b.setAttribute('aria-pressed', String(s.attendance === k));
    r.clear.hidden = !s.attendance || !data.canMark;
    r.node.hidden = !visible(s);
  }
  const visible = s => (show === 'all' || (show === 'none' ? !s.attendance : s.attendance === show)) && (!q.value.trim() || nameMatches(s.name, q.value.trim()));
  function drawChips() {
    const n = k => (k === 'all' ? data.invitees.length : k === 'none' ? data.invitees.filter(s => !s.attendance).length : data.invitees.filter(s => s.attendance === k).length);
    chips.replaceChildren(...[['all', 'הכל'], ['none', 'טרם נרשמו'], ['present', 'נוכחים'], ['late', 'איחור'], ['absent', 'חסרים']].map(([k, label]) =>
      el('button', { type: 'button', class: 'chip', 'aria-pressed': String(show === k), onclick: () => { show = k; setParams({ show: k === 'all' ? null : k }); drawChips(); for (const s of data.invitees) paintRow(s); } }, `${label} (${n(k)})`)));
  }
  for (const s of data.invitees) {
    const btns = new Map(MARKS.map(([k, label, ic]) => [k, el('button', { type: 'button', class: `ev-mark m-${k}`, 'aria-pressed': 'false', disabled: !data.canMark, 'aria-label': `${label}: ${s.name}`,
      onclick: () => { if (s.attendance !== k) mark([s], k); } }, icon(ic, { size: 20 }), el('span', {}, label))]));
    const clear = el('button', { type: 'button', class: 'icon-btn ev-clear', title: 'ניקוי הרישום', 'aria-label': `ניקוי הרישום של ${s.name}`, hidden: true, onclick: () => mark([s], 'clear') }, icon('undo', { size: 18 }));
    const node = el('div', { class: 'ev-row', role: 'listitem' },
      el('div', { class: 'ev-who' }, avatar(s, { size: 40 }), el('div', { class: 'ev-who-text' }, el('strong', {}, s.name), el('span', { class: 'muted' }, [s.group, s.yeshiva].filter(Boolean).join(' · ')))),
      el('div', { class: 'ev-marks', role: 'group', 'aria-label': `נוכחות: ${s.name}` }, [...btns.values()], clear));
    rows.set(s.id, { node, btns, clear });
    list.append(node);
    paintRow(s);
  }
  let timer = null;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { setParams({ q: q.value.trim() || null }); for (const s of data.invitees) paintRow(s); }, 120); });
  drawChips();
  const bulk = data.canMark ? menuButton('לכל מי שלא נרשם', [
    ['נוכח', () => bulkMark('present'), 'check'],
    ['חסר', () => bulkMark('absent'), 'x'],
  ], { iconName: 'users', variant: 'secondary' }) : null;
  async function bulkMark(status) {
    const rest = data.invitees.filter(s => !s.attendance);
    if (!rest.length) { toast('כולם כבר נרשמו'); return; }
    if (!(await confirmDialog({ title: 'רישום לכל מי שלא נרשם', message: `${rest.length} תלמידים יירשמו "${status === 'present' ? 'נוכח' : 'חסר'}". אפשר לשנות כל אחד בנפרד אחר כך.`, confirmLabel: `רישום ${rest.length}` }))) return;
    await mark(rest, status);
  }
  body.append(el('section', { class: 'card' }, el('div', { class: 'card-body ev-att' },
    el('div', { class: 'toolbar' }, el('div', { class: 'search' }, icon('search'), q), bulk), chips, note,
    data.invitees.length ? list : emptyState('users', 'אין מוזמנים', data.canManage ? 'אפשר להוסיף תלמידים בלשונית "מוזמנים".' : null))));
}

// ----- ציונים וסריקות (מבחן) -----
function gradesTab(body, data) {
  const ev = data.event;
  const mine = data.invitees.filter(s => 'grade' in s);
  const hidden = data.invitees.length - mine.length;
  const max = ev.maxGrade ?? 100;
  const rows = el('div', { class: 'gr-rows', role: 'list' });
  const byId = new Map(mine.map(s => [s.id, s]));
  const scanCell = new Map();

  async function save(s, changes, status) {
    status.textContent = 'שומר…'; status.className = 'gr-status';
    try { await api('POST', '/api/events/grade', { id: ev.id, studentId: s.id, ...changes }); Object.assign(s, 'grade' in changes ? { grade: changes.grade === '' ? null : Number(changes.grade) } : {}, 'note' in changes ? { gradeNote: changes.note } : {}); status.textContent = 'נשמר'; status.className = 'gr-status ok'; }
    catch (err) { status.textContent = 'לא נשמר'; status.className = 'gr-status err'; toast(err.message, { kind: 'error', duration: 8000 }); }
  }
  function drawScan(s) {
    const cell = scanCell.get(s.id);
    if (!cell) return;
    const picker = el('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png,image/webp', hidden: true, 'aria-label': `סריקה של ${s.name}`, onchange: async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try { s.documentId = await uploadScan(ev.id, s.id, file); toast(`הסריקה של ${s.name} נשמרה בתיק האישי`); drawScan(s); } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
    } });
    cell.replaceChildren(picker, s.documentId
      ? el('span', { class: 'gr-scan' }, el('a', { class: 'btn btn-quiet btn-sm', href: `/api/document?id=${encodeURIComponent(s.documentId)}`, target: '_blank', rel: 'noopener' }, icon('file', { size: 16 }), 'הסריקה'),
        data.canUpload ? button('', () => picker.click(), { variant: 'quiet', size: 'sm', iconName: 'refresh', ariaLabel: `החלפת הסריקה של ${s.name}`, title: 'החלפת הסריקה' }) : null)
      : data.canUpload ? button('העלאה', () => picker.click(), { variant: 'quiet', size: 'sm', iconName: 'upload' }) : el('span', { class: 'muted' }, '—'));
  }
  const inputs = [];
  for (const s of mine) {
    const status = el('span', { class: 'gr-status', 'aria-live': 'polite' });
    const grade = input({ type: 'number', inputmode: 'decimal', min: 0, max, step: 'any', value: s.grade ?? '', class: 'input gr-grade', 'aria-label': `ציון: ${s.name}`,
      onchange: e => save(s, { grade: e.target.value }, status),
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); inputs[inputs.indexOf(e.target) + 1]?.focus(); } } });
    inputs.push(grade);
    const noteBox = input({ value: s.gradeNote ?? '', maxlength: 500, placeholder: 'הערה', class: 'input gr-note', 'aria-label': `הערה: ${s.name}`, onchange: e => save(s, { note: e.target.value }, status) });
    const cell = el('div', { class: 'gr-scan-cell' });
    scanCell.set(s.id, cell);
    rows.append(el('div', { class: 'gr-row', role: 'listitem' },
      el('div', { class: 'gr-who' }, el('strong', {}, s.name), el('span', { class: 'muted' }, [s.group, s.attendance ? { present: 'נכח', late: 'איחר', absent: 'חסר' }[s.attendance] : null].filter(Boolean).join(' · '))),
      el('div', { class: 'gr-grade-wrap' }, grade, el('span', { class: 'muted' }, `/ ${max}`)), noteBox, cell, status));
    drawScan(s);
  }
  const summary = textarea({ rows: 2, maxlength: 2000, value: ev.summary ?? '', 'aria-label': 'הערה כללית על המבחן', placeholder: 'למשל: החומר שנבחן, רמת המבחן, מה לחזק' });
  const saveSummary = button('שמירה', async () => { try { await api('POST', '/api/events/save', { id: ev.id, summary: summary.value }); ev.summary = summary.value; toast('ההערה הכללית נשמרה'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { size: 'sm' });
  const bulkInput = el('input', { type: 'file', multiple: true, accept: 'application/pdf,image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'בחירת סריקות', onchange: e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) bulkScans(ev, files, byId, () => { for (const s of mine) drawScan(s); }); } });
  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'ציונים'),
      el('div', { class: 'card-actions' }, data.canUpload ? button('העלאת סריקות (כמה קבצים)', () => bulkInput.click(), { iconName: 'upload' }) : null, bulkInput)),
      el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
        el('p', { class: 'field-hint', style: { margin: 0 } }, `כל ציון נשמר מיד כשיוצאים מהשדה, ומקש Enter עובר לתלמיד הבא. סריקה נשמרת בתיק האישי של התלמיד, בקטגוריה "מבחן", ומוצגת לו ולהוריו באזור האישי.${data.canUpload ? ' בהעלאה של כמה קבצים, כל קובץ משויך לתלמיד לפי המספר המזהה או השם שבשם הקובץ.' : ''}`),
        hidden ? el('p', { class: 'field-hint', style: { margin: 0 } }, icon('info', { size: 14 }), ` ${hidden} מהמוזמנים אינם בקבוצות שלך, ולכן הציונים שלהם לא מוצגים כאן.`) : null,
        mine.length ? rows : emptyState('users', 'אין תלמידים להצגה', null))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הערה כללית על המבחן')), el('div', { class: 'card-body', style: { display: 'grid', gap: '8px' } }, summary, el('div', {}, saveSummary))));
}

async function uploadScan(eventId, studentId, file) {
  if (file.size > MAX_SCAN) throw new Error(`הקובץ ${file.name} גדול מדי (${fileSize(file.size)}, עד 15MB)`);
  const r = await api('POST', '/api/events/scan', { id: eventId, studentId, dataUrl: await fileToDataUrl(file), fileName: file.name });
  return r.documentId;
}

/** העלאת כמה סריקות יחד: התאמה לפי שם הקובץ, תיקון ביד של מה שלא הותאם, והעלאה אחת אחת */
async function bulkScans(ev, files, byId, onDone) {
  let r;
  try { r = await api('POST', '/api/events/scans/match', { id: ev.id, files: files.map(f => f.name) }); } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const options = [['', 'לא לשייך'], ...r.students.map(s => [s.id, s.name])];
  const BY = { code: 'לפי המספר המזהה', name: 'לפי השם', partial: 'לפי שם המשפחה בלבד: כדאי לבדוק' };
  const picks = files.map((f, i) => {
    const m = r.matches[i] ?? {};
    const sel = select(options, { value: m.studentId ?? '', 'aria-label': `התלמיד של ${f.name}`, class: 'input' });
    return { file: f, sel, m, status: el('span', { class: 'gr-status' }) };
  });
  const unmatched = picks.filter(p => !p.m.studentId).length;
  const progress = el('p', { class: 'field-hint', 'aria-live': 'polite' }, unmatched ? `${unmatched} קבצים לא הותאמו לתלמיד. אפשר לבחור ביד, או להשאיר "לא לשייך".` : 'כל הקבצים הותאמו. אפשר לבדוק ולשנות לפני ההעלאה.');
  const table = el('div', { class: 'scan-rows', role: 'list' }, picks.map(p => el('div', { class: `scan-row${p.m.studentId ? '' : ' is-warn'}${p.m.by === 'partial' ? ' is-partial' : ''}`, role: 'listitem' },
    el('div', { class: 'scan-file' }, el('strong', { dir: 'auto' }, p.file.name), el('span', { class: 'muted' }, ' · ', el('bdi', {}, fileSize(p.file.size)))),
    p.sel,
    el('div', { class: 'scan-how muted' }, p.m.studentId ? BY[p.m.by] ?? '' : p.m.candidates?.length ? `אולי: ${p.m.candidates.slice(0, 3).map(c => c.name).join(' / ')}` : 'לא נמצא תלמיד מתאים', ' ', p.status))));
  let running = false;
  const d = dialog({ title: `שיוך ${files.length} סריקות לתלמידים`, size: 'lg', body: el('div', { style: { display: 'grid', gap: '10px' } }, progress, table),
    actions: [button('העלאה', async () => {
      if (running) return;
      const chosen = picks.filter(p => p.sel.value);
      const dup = chosen.map(p => p.sel.value).filter((v, i, a) => a.indexOf(v) !== i);
      if (dup.length && !(await confirmDialog({ title: 'שני קבצים לאותו תלמיד', message: 'לחלק מהתלמידים נבחר יותר מקובץ אחד. הקובץ האחרון יחליף את הקודם. להמשיך?', confirmLabel: 'להמשיך' }))) return;
      running = true;
      let ok = 0;
      for (const [i, p] of chosen.entries()) {
        progress.textContent = `מעלה ${i + 1} מתוך ${chosen.length}…`;
        try { const docId = await uploadScan(ev.id, p.sel.value, p.file); const s = byId.get(p.sel.value); if (s) s.documentId = docId; p.status.textContent = 'נשמר'; p.status.className = 'gr-status ok'; ok++; }
        catch (err) { p.status.textContent = err.message; p.status.className = 'gr-status err'; }
      }
      running = false;
      progress.textContent = `${ok} מתוך ${chosen.length} נשמרו בתיקים האישיים.${picks.length - chosen.length ? ` ${picks.length - chosen.length} לא שויכו.` : ''}`;
      onDone();
      if (ok === chosen.length) { toast(ok === 1 ? 'הסריקה נשמרה בתיק האישי' : `${ok} סריקות נשמרו בתיקים האישיים`); d.close(); }
    }, { variant: 'primary', iconName: 'upload', busyLabel: 'מעלה…' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
}

// ----- מוזמנים: עריכה ביד ורענון לפי הסינון -----
function inviteesTab(body, data) {
  const ev = data.event;
  const chosen = new Set();
  const q = input({ type: 'search', placeholder: 'חיפוש ברשימה…', 'aria-label': 'חיפוש ברשימת המוזמנים' });
  const listHost = el('div', {});
  const draw = () => {
    const term = q.value.trim();
    const shown = data.invitees.filter(s => !term || nameMatches(s.name, term));
    listHost.replaceChildren(
      selectionBar({ count: chosen.size, total: data.invitees.length, onAll: on => { chosen.clear(); if (on) for (const s of shown) chosen.add(s.id); draw(); },
        extra: [button(chosen.size ? `הסרה מהרשימה (${chosen.size})` : 'הסרה מהרשימה', removeChosen, { variant: 'quiet', size: 'sm', iconName: 'trash' })] }),
      el('div', { class: 'picklist ev-invitees', role: 'group', 'aria-label': 'המוזמנים' }, shown.length ? shown.map(s => el('label', {},
        el('input', { type: 'checkbox', checked: chosen.has(s.id), onchange: e => { if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id); draw(); } }),
        el('span', {}, s.name), el('span', { class: 'muted pick-group' }, s.group ?? ''), s.source === 'manual' ? el('span', { class: 'tag' }, 'נוסף ביד') : null,
        s.attendance ? el('span', { class: `tag ev-tag-${s.attendance}` }, { present: 'נכח', late: 'איחר', absent: 'חסר' }[s.attendance]) : null)) : [el('p', { class: 'muted', style: { margin: '8px' } }, 'אין תלמידים שמתאימים לחיפוש.')]));
  };
  async function removeChosen() {
    if (!chosen.size) { toast('לא נבחרו תלמידים', { kind: 'error' }); return; }
    if (!(await confirmDialog({ title: 'הסרה מרשימת המוזמנים', message: `${chosen.size} תלמידים יוסרו מהרשימה. מה שכבר נרשם להם נשמר, ואפשר להוסיף אותם שוב. רענון לפי הסינון לא יחזיר אותם.`, confirmLabel: 'הסרה' }))) return;
    try { await api('POST', '/api/events/invitees', { id: ev.id, remove: [...chosen] }); toast('הרשימה עודכנה'); ctx.softReload?.(); } catch (err) { toast(err.message, { kind: 'error' }); }
  }
  async function addStudents() {
    let all;
    try { all = (await load('/api/students')).students; } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const { studentPicker } = await import('./picker.mjs');
    const already = new Set(data.invitees.map(s => s.id));
    const pick = new Set();
    const d = dialog({ title: 'הוספת תלמידים לאירוע', size: 'lg', body: studentPicker({ all: all.filter(s => !already.has(s.id)), chosen: pick }), actions: [
      button('הוספה', async () => {
        if (!pick.size) { d.close(); return; }
        try { await api('POST', '/api/events/invitees', { id: ev.id, add: [...pick] }); d.close(); toast(`נוספו ${pick.size} תלמידים`); ctx.softReload?.(); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  async function refresh() {
    let r;
    try { r = await api('POST', '/api/events/refresh', { id: ev.id }); } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const part = (title, list) => (list.length ? el('div', {}, el('h3', { class: 'mini-title' }, `${title} (${list.length})`), el('p', { style: { margin: 0 } }, list.slice(0, 60).map(s => s.name).join(', '), list.length > 60 ? ` ועוד ${list.length - 60}` : '')) : null);
    if (!r.add.length && !r.remove.length) { toast(`הרשימה כבר מעודכנת לפי הסינון${r.kept.length ? ` (${r.kept.length} שכבר לא מתאימים נשארו, כי נרשם להם משהו)` : ''}`, { duration: 6000 }); return; }
    const d = dialog({ title: 'רענון לפי הסינון', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, `לפי: ${ev.audienceText}`),
      part('יתווספו', r.add), part('יוסרו (כבר לא מתאימים)', r.remove),
      part('לא מתאימים יותר, אבל נשארים כי כבר נרשם להם משהו', r.kept), part('הוסרו ביד ולא יחזרו', r.skipped)),
    actions: [button('עדכון הרשימה', async () => {
      try { await api('POST', '/api/events/refresh', { id: ev.id, apply: true }); d.close(); toast('הרשימה עודכנה'); ctx.softReload?.(); } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  q.addEventListener('input', draw);
  draw();
  body.append(el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, `המוזמנים (${data.invitees.length})`),
    el('div', { class: 'card-actions' }, button('הוספת תלמידים', addStudents, { iconName: 'plus', size: 'sm' }),
      ev.audience?.mode && ev.audience.mode !== 'manual' ? button('רענון לפי הסינון', refresh, { iconName: 'refresh', size: 'sm' }) : null)),
  el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'field-hint', style: { margin: 0 } }, ev.audience?.mode === 'manual' ? 'הרשימה נבנתה ביד.' : `הרשימה נבנתה לפי: ${ev.audienceText}. "רענון לפי הסינון" מוסיף מי שמתאים עכשיו ומסיר מי שכבר לא מתאים (מי שנוסף ביד נשאר).`),
    el('div', { class: 'search' }, icon('search'), q), listHost)));
}

// ----- הודעה למוזמנים: מעבר למסך השליחה לרבים עם הרשימה ונוסח מוצע -----
export function suggestedText(ev) {
  const when = `${hebrewDate(ev.date, { weekday: true })}${ev.time ? ` בשעה ${ev.time}` : ''}`;
  // ב / ל לפני מילה עם ה' הידיעה מחליפות אותה: "האולם" -> "באולם", "האסיפה" -> "לאסיפה"
  const prefix = (letter, word) => (/^ה/.test(word) ? `${letter}${word.slice(1)}` : `${letter}${word}`);
  const place = ev.place ? `, ${prefix('ב', ev.place)}` : '';
  return ev.kind === 'exam'
    ? `שלום {שם פרטי}, תזכורת: ${ev.title} יתקיים ${when}${place}. בהצלחה!`
    : `שלום {שם פרטי}, הנך מוזמן ${prefix('ל', ev.title)}, ${when}${place}.`;
}

export function openMessageDialog(ev, invitees) {
  const groups = [['all', 'כל המוזמנים', invitees], ['none', 'מי שעוד לא נרשם', invitees.filter(s => !s.attendance)], ['absent', 'מי שחסר', invitees.filter(s => s.attendance === 'absent')]].filter(([, , l], i) => i === 0 || l.length);
  let who = 'all';
  const whoSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'למי' });
  const drawWho = () => whoSeg.replaceChildren(...groups.map(([k, label, l]) => el('button', { type: 'button', 'aria-pressed': String(who === k), onclick: () => { who = k; drawWho(); } }, `${label} (${l.length})`)));
  drawWho();
  const box = (label, on) => { const c = el('input', { type: 'checkbox', checked: on }); return { c, node: el('label', { class: 'check' }, c, label) }; };
  const ch = { smsStudent: box('סמס', true), waStudent: box('וואטסאפ', false), emailStudent: box('מייל', false), smsParents: box('סמס להורים', false), waParents: box('וואטסאפ להורים', false), emailParents: box('מייל להורים', false) };
  const text = textarea({ rows: 4, maxlength: 1500, value: suggestedText(ev), 'aria-label': 'נוסח ההודעה' });
  const d = dialog({ title: 'הודעה למוזמנים', size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
    field('למי', whoSeg),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'לתלמידים'), el('div', { class: 'chips' }, ch.smsStudent.node, ch.waStudent.node, ch.emailStudent.node),
      el('details', {}, el('summary', {}, 'גם להורים'), el('div', { class: 'chips' }, ch.smsParents.node, ch.waParents.node, ch.emailParents.node))),
    field('נוסח מוצע', text, { hint: 'אפשר לערוך כאן או במסך השליחה. {שם פרטי} מתמלא לכל תלמיד.' })),
  actions: [button('המשך למסך השליחה', () => {
    const list = groups.find(g => g[0] === who)[2];
    if (!list.length) { toast('אין נמענים', { kind: 'error' }); return; }
    const channels = Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, v.c.checked]));
    if (!Object.values(channels).some(Boolean)) { toast('צריך לבחור לפחות ערוץ אחד', { kind: 'error' }); return; }
    const preset = setSmsPreset({ studentIds: list.map(s => s.id), text: text.value, subject: `${ev.title} · ${hebrewDate(ev.date)}`, channels, source: `event:${ev.id}` });
    d.close();
    go('/sms', { tab: 'send', preset });
  }, { variant: 'primary', iconName: 'send' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

// ===== טופס: אסיפה או מבחן חדש, ועריכה =====
function formScreen(id) {
  return screen(id ? 'עריכת אירוע' : 'אסיפה או מבחן חדש', async () => {
    if (!ctx.can('events.manage')) return el('div', { class: 'page' }, emptyState('lock', 'אין לך הרשאה ליצור או לערוך אסיפות ומבחנים', null));
    const current = id ? (await load(`/api/event?id=${encodeURIComponent(id)}`)).event : null;
    let kind = current?.kind ?? (param('kind') === 'exam' ? 'exam' : 'meeting');
    const kindSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סוג' });
    const title = input({ maxlength: 160, value: current?.title ?? '', required: true });
    const date = hebrewDatePicker({ value: current?.date ?? param('date') ?? todayIso(), label: 'תאריך' });
    const time = input({ type: 'time', value: current?.time ?? '', 'aria-label': 'שעת התחלה' });
    const endTime = input({ type: 'time', value: current?.endTime ?? '', 'aria-label': 'שעת סיום' });
    const place = input({ maxlength: 160, value: current?.place ?? '', placeholder: 'למשל: האולם הגדול' });
    const notes = textarea({ rows: 3, maxlength: 2000, value: current?.notes ?? '', placeholder: 'מה להביא, מי מדבר, על מה המבחן' });
    const maxGrade = input({ type: 'number', min: 1, max: 1000, value: current?.maxGrade ?? 100 });
    const maxField = field('ציון מרבי', maxGrade);
    const toParents = el('input', { type: 'checkbox', checked: current?.gradesToParents !== false });
    const parentsField = el('label', { class: 'check' }, toParents, 'להציג את הציונים להורים באזור האישי');
    const drawKind = () => {
      kindSeg.replaceChildren(...Object.entries(KIND).map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(kind === k), onclick: () => { kind = k; drawKind(); } }, label)));
      title.placeholder = kind === 'exam' ? 'למשל: מבחן בגמרא, פרק שני' : 'למשל: אסיפת הורים';
      maxField.hidden = kind !== 'exam'; parentsField.hidden = kind !== 'exam';
    };
    drawKind();
    const audience = current ? null : await audiencePicker();
    const notify = el('input', { type: 'checkbox' });
    const save = button(id ? 'שמירה' : 'שמירה ויצירה', async () => {
      const payload = { kind, title: title.value, date: date.value, time: time.value || null, endTime: endTime.value || null, place: place.value, notes: notes.value, ...(kind === 'exam' ? { maxGrade: maxGrade.value, gradesToParents: toParents.checked } : {}) };
      if (!payload.title.trim()) { toast('צריך כותרת', { kind: 'error' }); title.focus(); return; }
      try {
        const r = await api('POST', '/api/events/save', id ? { id, ...payload } : { ...payload, ...audience.value() });
        rememberRecent('eventPlace', payload.place);
        toast(id ? 'נשמר' : `נוצר. ${r.counts.invited} מוזמנים.`);
        if (!id && notify.checked) {
          const fresh = await api('GET', `/api/event?id=${encodeURIComponent(r.id)}`);
          go(`/events/${encodeURIComponent(r.id)}`, {}, { replace: true });
          openMessageDialog(fresh.event, fresh.invitees);
        } else go(`/events/${encodeURIComponent(r.id ?? id)}`, {}, { replace: !id });
      } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
    }, { variant: 'primary', iconName: 'check', size: 'lg', busyLabel: 'שומר…' });
    return el('div', { class: 'page ev-form' },
      el('a', { href: id ? `/events/${encodeURIComponent(id)}` : '/events', class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'חזרה'),
      pageHeader(id ? `עריכה: ${current.title}` : 'אסיפה או מבחן חדש'),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מה ומתי')), el('div', { class: 'card-body', style: { display: 'grid', gap: '14px' } },
        field('סוג', kindSeg), field('כותרת', title, { required: true }),
        el('div', { class: 'form-grid' }, field('תאריך', date), field('שעה', time), field('מקום', withRecent(place, 'eventPlace'))),
        el('details', { class: 'filters', open: !!(current?.notes || current?.endTime || kind === 'exam') }, el('summary', {}, icon('sliders', { size: 16 }), 'פרטים נוספים: שעת סיום, הערות, ציון מרבי'),
          el('div', { style: { display: 'grid', gap: '12px', marginTop: '10px' } }, el('div', { class: 'form-grid' }, field('שעת סיום', endTime), maxField), parentsField, field('הערות', notes))))),
      audience ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'למי')), el('div', { class: 'card-body' }, audience.node)) : el('p', { class: 'field-hint' }, 'את רשימת המוזמנים עורכים בלשונית "מוזמנים" של האירוע.'),
      el('section', { class: 'card send-card' }, el('div', { class: 'card-body ev-save' },
        !id && ctx.can('messages.send') ? el('label', { class: 'check' }, notify, 'אחרי השמירה: הודעה למוזמנים (סמס, וואטסאפ או מייל)') : el('span'), save)));
  });
}

/** בחירת המוזמנים: קיצורים נוחים (כולם / קבוצות / ישיבות / נוכחות), הסינון המתקדם, ותוספת ביד. מראה כמה יוזמנו. */
async function audiencePicker() {
  const { filterLookups, filterBuilder } = await import('../filter-builder.mjs');
  let look;
  try { look = await filterLookups(); } catch { look = { groups: [], yeshivot: [], buckets: [] }; }
  let mode = 'groups';
  const groups = new Set(); const yeshivot = new Set(); const extra = new Map();
  const minPct = input({ type: 'number', min: 0, max: 100, placeholder: 'מ־', 'aria-label': 'נוכחות מאחוז' });
  const maxPct = input({ type: 'number', min: 0, max: 100, placeholder: 'עד', 'aria-label': 'נוכחות עד אחוז' });
  const period = select(PERIODS.filter(([k]) => k !== 'ranges'), { 'aria-label': 'בתקופה', value: 'year' });
  const days = input({ type: 'number', min: 1, max: 400, value: 30, 'aria-label': 'מספר הימים', hidden: true, style: { width: '90px' } });
  let builder = null;
  const modeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'איך בוחרים' });
  const panel = el('div', { class: 'ev-aud-panel' });
  const extraHost = el('div', { class: 'chosen' });
  const count = el('div', { class: 'ev-aud-count', 'aria-live': 'polite' });
  const MODES = [['all', 'כולם'], ['groups', 'קבוצות רישום'], ['yeshivot', 'ישיבות'], ['attendance', 'אחוז נוכחות'], ['filter', 'סינון מתקדם'], ['manual', 'בחירה ביד']];
  const chipList = (list, set) => el('div', { style: { display: 'grid', gap: '6px' } },
    el('div', { class: 'row-actions' }, button('בחר הכל', () => { for (const x of list) set.add(String(x.id)); drawPanel(); changed(); }, { variant: 'quiet', size: 'sm' }), button('נקה בחירה', () => { set.clear(); drawPanel(); changed(); }, { variant: 'quiet', size: 'sm' })),
    el('div', { class: 'chips', role: 'group' }, list.map(x => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(set.has(String(x.id))), onclick: e => { const k = String(x.id); if (set.has(k)) set.delete(k); else set.add(k); e.currentTarget.setAttribute('aria-pressed', String(set.has(k))); changed(); } }, x.name))));
  function drawPanel() {
    modeSeg.replaceChildren(...MODES.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(mode === k), onclick: () => { mode = k; drawPanel(); changed(); } }, label)));
    if (mode === 'all') panel.replaceChildren(el('p', { class: 'muted', style: { margin: 0 } }, 'כל התלמידים שלא עזבו ולא מושהים (מתוך התלמידים שאתה רואה).'));
    else if (mode === 'groups') panel.replaceChildren(chipList(look.groups, groups));
    else if (mode === 'yeshivot') panel.replaceChildren(chipList(look.yeshivot, yeshivot));
    else if (mode === 'attendance') panel.replaceChildren(el('div', { class: 'toolbar' }, el('span', {}, 'נוכחות בין'), minPct, el('span', {}, 'ל־'), maxPct, el('span', {}, 'אחוז,'), period, days));
    else if (mode === 'filter') { builder ??= filterBuilder({ value: { op: 'and', rules: [{ field: 'attendance', cmp: 'between', value: '', value2: '', period: { kind: 'year' } }] }, lookups: look, counter: false, onChange: () => changed() }); panel.replaceChildren(builder); }
    else panel.replaceChildren(el('p', { class: 'muted', style: { margin: 0 } }, 'רק התלמידים שתוסיף בכפתור "הוספת תלמידים ביד".'));
  }
  const drawExtra = () => extraHost.replaceChildren(...[...extra].map(([sid, name]) => el('span', { class: 'pill' }, name,
    el('button', { type: 'button', class: 'pill-x', 'aria-label': `הסרת ${name}`, onclick: () => { extra.delete(sid); drawExtra(); changed(); } }, icon('x', { size: 14 })))));
  const addManual = button('הוספת תלמידים ביד', async () => {
    let all;
    try { all = (await load('/api/students')).students; } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const { studentPicker } = await import('./picker.mjs');
    const pick = new Set(extra.keys());
    const d = dialog({ title: 'הוספת תלמידים', size: 'lg', body: studentPicker({ all, chosen: pick }), actions: [
      button('אישור', () => { extra.clear(); for (const sid of pick) extra.set(sid, all.find(s => s.id === sid)?.name ?? sid); drawExtra(); d.close(); changed(); }, { variant: 'primary' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }, { iconName: 'plus', size: 'sm', variant: 'quiet' });
  const value = () => {
    const a = { mode };
    if (mode === 'groups') a.groups = [...groups];
    if (mode === 'yeshivot') a.yeshivot = [...yeshivot];
    if (mode === 'attendance') a.attendance = { min: minPct.value === '' ? null : Number(minPct.value), max: maxPct.value === '' ? null : Number(maxPct.value), period: period.value === 'days' ? { kind: 'days', days: Number(days.value) || 30 } : { kind: period.value } };
    if (mode === 'filter') a.filter = builder?.value ?? null;
    return { audience: a, studentIds: [...extra.keys()] };
  };
  let timer = null; let seq = 0; let last = null;
  // הרשימה שהתקבלה נפתחת ממשולש, ואפשר לערוך אותה שם: להוריד סימון (לא יוזמן), להחזיר, ולהוסיף תלמידים ביד
  const excluded = new Set();
  let listOpen = false;
  const invitedCount = () => (last?.students ?? []).filter(s => !excluded.has(s.id)).length;
  function drawCount() {
    if (!last) return;
    const n = invitedCount();
    const toggle = el('button', { type: 'button', class: 'invited-toggle', 'aria-expanded': String(listOpen), 'aria-controls': 'ev-invited-list', disabled: !last.students.length,
      title: listOpen ? 'סגירת הרשימה' : 'פתיחת הרשימה: אפשר להסיר תלמידים ולהוסיף', onclick: () => { listOpen = !listOpen; drawCount(); } },
    el('span', { class: 'tri', 'aria-hidden': 'true' }, '◂'), n === 1 ? 'יוזמן תלמיד אחד' : `יוזמנו ${n} תלמידים`, excluded.size ? el('span', { class: 'muted' }, excluded.size === 1 ? ' (תלמיד אחד הוסר ביד)' : ` (${excluded.size} הוסרו ביד)`) : null);
    if (!listOpen || !last.students.length) { count.replaceChildren(el('div', { class: 'invited-fold' }, toggle)); return; }
    const setAll = on => { for (const s of last.students) { if (on) excluded.delete(s.id); else excluded.add(s.id); } drawCount(); };
    const list = el('ul', { class: 'invited-list', id: 'ev-invited-list', 'aria-label': 'רשימת המוזמנים' }, last.students.map(s => el('li', { class: excluded.has(s.id) ? 'row-muted' : '' },
      el('label', { class: 'check grow' }, el('input', { type: 'checkbox', checked: !excluded.has(s.id), onchange: e => { if (e.target.checked) excluded.delete(s.id); else excluded.add(s.id); drawCount(); } }),
        el('span', {}, s.name, s.group ? el('span', { class: 'muted' }, ` · ${s.group}`) : null)),
      extra.has(s.id) ? el('span', { class: 'tag' }, 'נוסף ביד') : null)));
    count.replaceChildren(el('div', { class: 'invited-fold' }, toggle,
      el('div', { class: 'invited-tools' }, button('בחר הכל', () => setAll(true), { variant: 'quiet', size: 'sm' }), button('נקה בחירה', () => setAll(false), { variant: 'quiet', size: 'sm' }), addManualInline()),
      list));
  }
  function changed() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const v = value();
      const empty = (mode === 'groups' && !groups.size) || (mode === 'yeshivot' && !yeshivot.size) || (mode === 'attendance' && minPct.value === '' && maxPct.value === '') || (mode === 'filter' && !v.audience.filter);
      if (empty && !extra.size) { count.textContent = 'עוד לא נבחר למי.'; last = null; return; }
      const my = ++seq;
      if (!last) count.textContent = 'בודק כמה יוזמנו…';
      try {
        const next = await api('POST', '/api/events/preview', empty ? { audience: { mode: 'manual' }, studentIds: v.studentIds } : v);
        if (my !== seq) return;
        last = next;
        drawCount();
      } catch (err) { if (my === seq) count.textContent = err.message; }
    }, 400);
  }
  // "הוספת תלמידים" גם מתוך הרשימה הפתוחה: תלמיד שהוסר ומסומן מחדש בבוחר חוזר לרשימה
  const addManualInline = () => button('הוספת תלמידים', async () => {
    let all;
    try { all = (await load('/api/students')).students; } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const { studentPicker } = await import('./picker.mjs');
    const pick = new Set();
    const d = dialog({ title: 'הוספת תלמידים לרשימה', size: 'lg', body: studentPicker({ all, chosen: pick }), actions: [
      button('הוספה', () => { for (const sid of pick) { excluded.delete(sid); extra.set(sid, all.find(s => s.id === sid)?.name ?? sid); } drawExtra(); d.close(); changed(); }, { variant: 'primary' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }, { iconName: 'plus', size: 'sm', variant: 'quiet' });
  for (const c of [minPct, maxPct, days]) c.addEventListener('input', changed);
  period.addEventListener('change', () => { days.hidden = period.value !== 'days'; changed(); });
  drawPanel(); changed();
  return {
    node: el('div', { style: { display: 'grid', gap: '12px' } }, modeSeg, panel,
      el('div', { class: 'row-actions' }, addManual, extraHost),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'נשמרים גם הבחירה וגם הרשימה שהתקבלה. אחר כך אפשר לרענן את הרשימה לפי אותה בחירה, או להוסיף ולהסיר ביד.'),
      count),
    value: () => { const v = value(); const out = (mode === 'groups' && !groups.size) || (mode === 'yeshivot' && !yeshivot.size) ? { audience: { mode: 'manual' }, studentIds: v.studentIds } : v; return { ...out, excludeIds: [...excluded] }; },
  };
}
