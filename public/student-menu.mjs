// תפריט פעולות על שם של תלמיד, בכל מקום במערכת, וחיפוש כללי (Ctrl+K).
// לחיצה רגילה על השם נשארת כמו קודם (פותחת את הכרטיס). לחיצה ימנית, לחיצה ארוכה בטלפון, או ריחוף של חצי שנייה (אם המשתמש בחר)
// פותחים כרטיסון קטן: תמונה, שם, קבוצה, נוכחות, הרישום של היום שמוצג בלוח הבקרה (אתמול עד 21:30), ושורת סמלים לפעולות. סמל שאין הרשאה אליו לא מופיע.
// הכרטיסון לא מזיז שום דבר במסך, ונסגר בלחיצה בחוץ או ב־Esc.
import { el, api, load, icon, toast, avatar, loadPref, todayIso, addDays, CELL_STATUS, STATUS, phoneLink, dialog, button, input, field, select, hebrewDate, hebrewDatePicker, weekdayLetter, statusPill, preparePhoto, invalidateData, skeleton } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { go, href } from './nav.mjs';
import { nameMatches } from './names.mjs';
import { matchName } from './name-match.mjs';
import { navOpen, searchScreens, searchNorm } from './site-map.mjs';

const ACTIONS = [
  ['card', 'כרטיס התלמיד', 'user', () => true],
  ['approval', 'אישור חדש', 'file', () => ctx.can('approvals.create')],
  ['message', 'הודעה', 'message', () => ctx.can('messages.send')],
  ['fix', 'תיקון רישום (כל סדר וכל יום)', 'check', () => ctx.can('attendance.fix_past')],
  ['call', 'חיוג', 'phone', () => true],
  ['note', 'הערה', 'edit', () => ctx.can('notes.add')],
  ['ai', 'שאלה ל־AI על התלמיד', 'sparkles', () => ctx.can('ai.use')],
  ['remind', 'תזכורת על התלמיד', 'bell', () => !!ctx.openReminder && ctx.feature('reminders')],
  ['track', 'למעקב (רשימות מעקב)', 'eye', () => !!ctx.openTracking && ctx.feature('tracking')],
];
export const MENU_ACTIONS = ACTIONS.map(([k, label]) => [k, label]);

let card = null, hoverTimer = null, pressTimer = null;
const prefs = () => ({ hover: true, icons: ACTIONS.map(a => a[0]), ...(loadPref('studentMenu', {}) ?? {}) });

function close() { card?.remove(); card = null; }

async function studentsIndex() {
  try { return (await load('/api/students?att=1')).students; } catch { return []; }
}
// The day the mini-card shows is the dashboard's day ("לא נכחו באף סדר"): the rule lives on the server (dashboardDay in src/dashboard.mjs),
// so before the cutoff (21:30) it is yesterday, and on Friday and Shabbat it is Thursday. The answer is kept until the next cutoff.
let shown = null;
const dayKnown = () => shown && Date.now() < shown.until;
function shownDay() {
  if (dayKnown()) return Promise.resolve(shown);
  return api('GET', '/api/dashboard/day').then(r => {
    shown = { ...r, until: Date.now() + Math.min(Number(r.changesIn) || 0, 5 * 60_000) };
    return shown;
  }).catch(() => { const t = todayIso(); return { day: t, today: t }; });   // no answer (offline): the calendar day, as before
}
/** "היום:" when the day shown is today, otherwise its weekday and Hebrew date ("יום ה׳, י״ח כסלו:") */
const dayLabel = d => (d.day === d.today ? 'היום: ' : `יום ${weekdayLetter(d.day)}, ${hebrewDate(d.day, { style: 'short' })}: `);
async function dayCells(id, dayPromise) {
  const d = await dayPromise;
  try {
    const g = await load(`/api/attendance?from=${d.day}&to=${d.day}`);
    const s = g.students.find(x => x.id === id);
    return { d, list: s ? g.slots.map((sl, i) => ({ name: sl.shortName ?? sl.name, st: CELL_STATUS[s.cells[i]] })).filter(x => x.st) : [] };
  } catch { return { d, list: [] }; }
}

async function run(key, s) {
  close();
  if (key === 'card') go(`/student/${encodeURIComponent(s.id)}`);
  else if (key === 'approval') (await import('./screens/approvals.mjs')).openApprovalForm({ preselected: [s.id] });
  else if (key === 'message') go('/sms', { tab: 'send', students: [s.id] });
  else if (key === 'remind') ctx.openReminder?.({ type: 'student', studentId: s.id, label: s.name });
  else if (key === 'track') ctx.openTracking?.([s.id], { names: { [s.id]: s.name } });
  else if (key === 'note') go(`/student/${encodeURIComponent(s.id)}/notes`);
  else if (key === 'ai') ctx.openAssistant?.({ context: { screen: 'תלמיד', studentIds: [s.id] }, prompt: `תן לי תמונת מצב קצרה על ${s.name}: נוכחות, אישורים, ומה דורש תשומת לב.`, autoSend: true });
  else if (key === 'call') { if (s.phone) location.href = `tel:${s.phone}`; else toast('אין מספר טלפון לתלמיד', { kind: 'error' }); }
  else if (key === 'fix') openFix(s);
}

/**
 * תיקון רישום עם מעבר בין סדרים וימים: חיצים לסדר הקודם / הבא (גם ליום הקודם / הבא), בחירת תאריך וסדר ידנית,
 * ובכל סדר רואים את הרישום הקיים ומשנים אותו במקום. נפתח בסדר שמתקיים עכשיו, ואם אין כזה, בסדר האחרון שהסתיים, גם אם הוא מאתמול
 * (ואז גם התאריך של אתמול). הכלל בשרת, בפונקציה אחת: fixDefaultSlot ב־src/schedule.mjs, דרך GET /api/attendance/fix-default.
 */
export async function openFix(s) {
  const today = todayIso();
  // משגיח, מנהל ואדמין (מי שנותן אישורים) עוברים גם לסדרים הבאים, כדי לתת אישור מראש. רישום נוכחות: רק עד היום.
  const lastDay = ctx.can('approvals.create') ? addDays(today, 180) : today;
  // k = -1: no seder chosen (the opening seder could not be learned; the dialog says so and lets the user pick)
  let date = today, slots = [], row = null, k = -1, first = true, pickNote = null;
  const photo = avatar(s, { size: 56 });
  const head = el('div', { class: 'fix-nav' });
  const body = el('div', { class: 'fix-body' });
  const mins = input({ type: 'number', inputmode: 'numeric', min: 0, max: 600, value: '10', 'aria-label': 'דקות איחור', style: { width: '80px' } });
  const d = dialog({ title: 'תיקון רישום', size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
    el('div', { class: 'inline-row', style: { gap: '10px', alignItems: 'center' } }, photo, el('div', {}, el('strong', {}, s.name), el('div', { class: 'muted' }, [s.group, s.yeshiva].filter(Boolean).join(' · ')))),
    head, body), actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  // pick: 'first' / 'last' of the day, { sederId } (the dialog's opening seder), 'none' (the user picks), or nothing (stay on the same position)
  async function loadDay(next, pick, pending = null) {
    date = next;
    const g = await (pending ?? load(`/api/attendance?from=${date}&to=${date}`, { fresh: true }));
    slots = g.slots; row = g.students.find(x => x.id === s.id) ?? null;
    const at = pick?.sederId ? slots.findIndex(sl => sl.sederId === pick.sederId) : -1;
    if (at >= 0) k = at;
    else if (pick === 'none') k = -1;
    else if (pick === 'last' || pick?.sederId) k = slots.length - 1;
    else if (pick === 'first') k = 0;
    else k = Math.min(Math.max(0, k), slots.length - 1);
    draw();
  }
  const step = async dir => {
    if (k < 0 && slots.length) { k = dir > 0 ? 0 : slots.length - 1; draw(); return; }
    if (dir < 0 && k > 0) { k -= 1; draw(); return; }
    if (dir > 0 && k < slots.length - 1) { k += 1; draw(); return; }
    // מעבר יום: מדלגים על ימים בלי סדרים (עד שבוע)
    for (let i = 1; i <= 7; i++) {
      const next = addDays(date, dir * i);
      if (next > lastDay) { toast(lastDay === today ? 'אין סדרים אחרי היום' : 'אפשר לעבור עד חצי שנה קדימה'); return; }
      const g = await load(`/api/attendance?from=${next}&to=${next}`, { fresh: true }).catch(() => null);
      if (g?.slots?.length) { await loadDay(next, dir < 0 ? 'last' : 'first'); return; }
    }
  };
  function draw() {
    const picker = hebrewDatePicker({ label: 'תאריך', value: date, max: lastDay, onChange: () => loadDay(picker.value, 'first').catch(err => toast(err.message, { kind: 'error' })) });
    const sederSel = select([...(k < 0 ? [['', 'בחירת סדר…']] : []), ...slots.map((sl, i) => [String(i), sl.name])],
      { value: k < 0 ? '' : String(k), 'aria-label': 'סדר', onchange: e => { if (e.target.value === '') return; k = Number(e.target.value); draw(); } });
    head.replaceChildren(
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסדר הקודם', title: 'הסדר הקודם', onclick: () => step(-1) }, icon('chevronRight')),
      picker, slots.length ? sederSel : el('span', { class: 'muted' }, 'אין סדרים ביום הזה'),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסדר הבא', title: 'הסדר הבא', onclick: () => step(1) }, icon('chevronLeft')));
    if (!slots.length) { body.replaceChildren(); return; }
    if (k < 0) { body.replaceChildren(el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), pickNote ?? 'בחר סדר מהרשימה.')); return; }
    const slot = slots[k];
    const ahead = slot.date > today || (slot.startsAt && Date.parse(slot.startsAt) > Date.now());
    const st = CELL_STATUS[row?.cells?.[k]] ?? null;
    const m = row?.minutes?.[k] ?? null;
    const setTo = async (next, lateMinutes = null) => {
      if (next === 'late' && !(Number.isInteger(lateMinutes) && lateMinutes >= 0 && lateMinutes <= 600)) { toast('מספר דקות לא תקין', { kind: 'error' }); return; }
      try { await api('POST', '/api/attendance/set', { studentId: s.id, sederId: slot.sederId, date: slot.date, status: next, lateMinutes }); invalidateData(); toast('הרישום עודכן'); await loadDay(date); }
      catch (err) { toast(err.message, { kind: 'error' }); }
    };
    // the native replaceChildren shows null as the text "null" (CLAUDE.md §11), so the parts that are not there are left out first
    body.replaceChildren(...[
      el('p', { style: { margin: 0 } }, `${slot.name} · ${hebrewDate(slot.date, { weekday: true })}`),
      el('div', {}, 'הרישום עכשיו: ', st ? statusPill(st, m != null ? `${m} דק׳` : null) : el('span', { class: 'muted' }, 'אין רישום')),
      ahead ? el('p', { class: 'notice' }, icon('clock'), 'הסדר הזה עוד לא התחיל. אפשר לתת לו אישור מראש; רישום נוכחות אפשר רק מתחילת הסדר.') : null,
      ahead ? null : el('div', { class: 'status-choices' },
        el('button', { class: 'choice present', type: 'button', onclick: () => setTo('present') }, icon('check', { size: 22 }), 'נוכח'),
        el('button', { class: 'choice late', type: 'button', onclick: () => setTo('late', Number(mins.value)) }, icon('clock', { size: 22 }), 'איחור'),
        el('button', { class: 'choice absent', type: 'button', onclick: () => setTo('absent') }, icon('x', { size: 22 }), 'חסר')),
      ahead ? null : field('דקות איחור (אם נבחר איחור)', mins),
      el('div', { class: 'inline-row', style: { gap: '8px', flexWrap: 'wrap' } },
        st && !ahead ? button('ניקוי רישום', () => setTo('clear'), { variant: 'quiet', iconName: 'undo', size: 'sm' }) : null,
        ctx.can('approvals.create') ? button(ahead ? 'אישור מראש לסדר הזה…' : 'מתן אישור לסדר הזה…', async () => {
          d.close();
          (await import('./screens/approvals.mjs')).openApprovalForm({ preselected: [s.id], start: { date: slot.date, sederId: slot.sederId }, end: { date: slot.date, sederId: slot.sederId } });
        }, { variant: 'quiet', iconName: 'file', size: 'sm' }) : null)].filter(Boolean));
    if (first) { first = false; body.querySelector('.choice')?.focus({ preventScroll: true }); }
  }
  // one request: the opening seder together with that day's list of the student (yesterday's when the seder is yesterday's).
  // If it cannot be learned, the dialog does not guess (the old guess was the day's last seder): it says so and lets the user pick.
  body.replaceChildren(skeleton(3));
  let start = null, failed = null;
  try { start = await api('GET', `/api/attendance/fix-default?studentId=${encodeURIComponent(s.id)}&day=1`); } catch (err) { failed = err; }
  try {
    if (start?.day) await loadDay(start.day.date, start.sederId ? { sederId: start.sederId } : 'last', Promise.resolve(start.day));
    else {
      pickNote = `לא הצלחנו לברר איזה סדר מתקיים עכשיו${failed?.message ? ` (${failed.message})` : ''}. בחר תאריך וסדר.`;
      await loadDay(today, 'none');
    }
  } catch (err) { body.replaceChildren(el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), err.message)); }
}

/** החלפת תמונה מתוך הכרטיסון (כמו בכרטיס התלמיד) */
function replacePhoto(s) {
  const pick = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, onchange: async e => {
    const file = e.target.files?.[0];
    pick.remove();
    if (!file) return;
    try { const img = await preparePhoto(file); await api('POST', '/api/student/photo', { id: s.id, ...img }); invalidateData(); toast('התמונה עודכנה'); }
    catch (err) { toast(err.message, { kind: 'error' }); }
  } });
  document.body.append(pick);
  pick.click();
}

/** פתיחת הכרטיסון ליד אלמנט, לתלמיד לפי מזהה */
export async function openStudentMenu(id, anchor) {
  if (!ctx.can?.('students.view_full') || !ctx.feature?.('student_menu')) return false;
  const day = shownDay();   // asked together with the students list, so the card does not wait for it
  const all = await studentsIndex();
  const s = all.find(x => x.id === id);
  if (!s) return false;
  close();
  const p = prefs();
  const acts = ACTIONS.filter(([k, , , ok]) => p.icons.includes(k) && ok());
  const status = el('div', { class: 'sm-today muted' }, dayKnown() ? `${dayLabel(shown)}…` : '…');
  card = el('div', { class: 'student-menu', role: 'dialog', 'aria-label': `פעולות: ${s.name}` },
    el('div', { class: 'sm-head' }, avatar(s, { size: 68, zoom: true, onReplace: ctx.can('students.edit') ? () => { close(); replacePhoto(s); } : null }), el('div', { class: 'sm-who' }, el('strong', {}, s.name), el('span', { class: 'muted' }, [s.group, s.yeshiva].filter(Boolean).join(' · ')),
      s.att?.overall ? el('span', { class: `pct pct-${s.att.overall.color}` }, s.att.overall.primary) : null)),
    status,
    el('div', { class: 'sm-actions' }, acts.map(([k, label, ic]) => el('button', { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, onclick: () => run(k, s) }, icon(ic, { size: 20 })))));
  document.body.append(card);
  // מיקום: מתחת לשם (או מעליו אם אין מקום), בתוך המסך
  const r = anchor?.getBoundingClientRect?.() ?? { left: innerWidth / 2, right: innerWidth / 2, bottom: innerHeight / 3, top: innerHeight / 3 };
  const w = card.offsetWidth, h = card.offsetHeight;
  const x = Math.min(Math.max(8, (document.dir === 'rtl' ? r.right - w : r.left)), innerWidth - w - 8);
  const y = r.bottom + h + 8 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - h - 6);
  Object.assign(card.style, { left: `${x}px`, top: `${y}px` });
  card.querySelector('button')?.focus({ preventScroll: true });
  dayCells(id, day).then(({ d, list }) => {
    if (!status.isConnected) return;
    if (d.cutoff) status.title = `כמו בלוח הבקרה: עד ${d.cutoff} מוצג הרישום של אתמול, ומ־${d.cutoff} של היום. בשישי ובשבת: יום חמישי.`;
    status.replaceChildren(dayLabel(d), ...(list.length ? list.map(c => el('span', { class: `pill ${STATUS[c.st]?.cls ?? ''}` }, `${c.name} ${STATUS[c.st]?.label ?? ''}`)) : ['אין רישום']));
  });
  return true;
}

const idOf = target => {
  const a = target.closest?.('a[href^="/student/"], [data-student-id]');
  if (!a || a.closest('.student-menu')) return null;
  return { el: a, id: a.dataset.studentId ?? decodeURIComponent(new URL(a.href, location.href).pathname.split('/')[2] ?? '') };
};

/** מאזין אחד לכל המערכת */
export function startStudentMenu() {
  document.addEventListener('contextmenu', async e => {
    const hit = idOf(e.target);
    if (!hit || e.shiftKey) return;
    e.preventDefault();
    if (!(await openStudentMenu(hit.id, hit.el))) hit.el.click();
  });
  document.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse' || !prefs().hover) return;
    const hit = idOf(e.target);
    clearTimeout(hoverTimer);
    if (!hit) return;
    hoverTimer = setTimeout(() => { if (hit.el.matches(':hover')) openStudentMenu(hit.id, hit.el); }, 550);
  });
  document.addEventListener('pointerout', () => clearTimeout(hoverTimer));
  // טלפון: לחיצה ארוכה
  document.addEventListener('touchstart', e => {
    const hit = idOf(e.target);
    if (!hit) return;
    pressTimer = setTimeout(() => { pressTimer = 'fired'; openStudentMenu(hit.id, hit.el); }, 520);
  }, { passive: true });
  const cancel = () => { if (pressTimer !== 'fired') clearTimeout(pressTimer); };
  document.addEventListener('touchmove', cancel, { passive: true });
  document.addEventListener('touchend', e => { if (pressTimer === 'fired') { e.preventDefault(); pressTimer = null; } else cancel(); });
  document.addEventListener('pointerdown', e => { if (card && !card.contains(e.target)) close(); }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') close();
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K' || e.key === 'כ')) { e.preventDefault(); openSearch(); }
  });
  addEventListener('scroll', close, { passive: true });
}

// ===== חיפוש כללי =====
// 25.11 (the screens-and-settings search, stage 1): the screens come from the menu's own list and rule (public/site-map.mjs), so a
// screen the user may not open is not in the search at all (before, a fixed list of 14 showed everyone "ניהול והגדרות", "מייל"...),
// and every screen of his menu is, also by other names ("סמס", "הורים", "settings"). An action ("אישור לכהן") only for whoever may
// do it. The window opens at once: the students join when their list is in (the device's copy at once; else "טוען תלמידים…").
const ACT_WORDS = { אישור: 'approval', הודעה: 'message', סמס: 'message', כרטיס: 'card', תיקון: 'fix' };
const actAllowed = key => ({ approval: ctx.can('approvals.create') && navOpen('approvals'), message: ctx.can('messages.send') && navOpen('sms'), card: true, fix: ctx.can('attendance.fix_past') })[key] ?? false;
const SEARCH_ROWS = 30;           // room for every screen of the menu in an empty search, with the students and the actions

/** חיפוש אחד לכל דבר: תלמיד, מסך או פעולה ("אישור לכהן", "הודעה לכהן"). חצים ו־Enter, או לחיצה. */
export function openSearch() {
  // staff only, as the button in the top bar (a registrar has no search; the proposal of 25.11, 7.4)
  if (!ctx.can?.('students.view_full')) return;
  const already = document.querySelector('.gs-overlay input');
  if (already) { already.focus(); return; }
  let all = null;                 // the students; null while their list is on its way
  const box = el('input', { class: 'input', type: 'search', placeholder: 'חיפוש תלמיד, מסך או פעולה… (למשל: אישור לכהן)', 'aria-label': 'חיפוש כללי', autocomplete: 'off' });
  const list = el('ul', { class: 'gs-list', role: 'listbox', 'aria-label': 'תוצאות' });
  let items = [], pos = 0;
  const overlay = el('div', { class: 'gs-overlay', onclick: e => { if (e.target === overlay) done(); } }, el('div', { class: 'gs-box', role: 'dialog', 'aria-label': 'חיפוש כללי' },
    el('div', { class: 'search' }, icon('search'), box), list, el('p', { class: 'muted gs-hint' }, 'Enter פותח · חיצים לבחירה · לחיצה ימנית על תלמיד: תפריט פעולות · Esc סגירה')));
  const done = () => overlay.remove();
  const has = (label, q) => !q || searchNorm(label).includes(searchNorm(q));
  const draw = () => {
    const q = box.value.trim();
    const act = /^(אישור|הודעה|סמס|כרטיס|תיקון)\s+(?:ל|את\s+)?(.+)$/.exec(q);
    const actKey = act && actAllowed(ACT_WORDS[act[1]]) ? ACT_WORDS[act[1]] : null;
    const nameQ = act ? act[2] : q;
    const students = all ?? [];
    const byId = new Map(students.map(s => [s.id, s]));
    // חיפוש חכם בשמות (ראשי תיבות, כינויים, איות), ובנוסף לפי המספר המזהה
    const byName = !nameQ ? [] : ctx.feature?.('smart_autocomplete') !== false ? matchName(nameQ, students, { limit: 8 }).map(m => byId.get(m.studentId)).filter(Boolean)
      : students.filter(s => nameMatches(s.name, nameQ) || nameMatches(s.fullName ?? '', nameQ));
    const byNo = nameQ ? students.filter(s => nameMatches(s.studentNo ?? '', nameQ)) : [];
    const studs = [...new Set([...byName, ...byNo])].slice(0, 8);
    items = [];
    if (actKey) for (const s of studs.slice(0, 5)) items.push({ label: `${act[1]} · ${s.name}`, run: () => run(actKey, s), s });
    else for (const s of studs) items.push({ label: s.name, sub: [s.group, s.yeshiva].filter(Boolean).join(' · '), run: () => go(`/student/${encodeURIComponent(s.id)}`), s });
    for (const sc of searchScreens(q)) items.push({ label: sc.label, sub: 'מסך', icon: sc.icon, run: () => go(sc.path) });
    if (actAllowed('approval') && has('אישור חדש', q)) items.push({ label: 'אישור חדש', sub: 'פעולה', run: async () => (await import('./screens/approvals.mjs')).openApprovalForm({}) });
    if (actAllowed('message') && has('הודעה חדשה', q)) items.push({ label: 'הודעה חדשה לרבים', sub: 'פעולה', run: () => go('/sms', { tab: 'send' }) });
    if (q && ctx.can?.('ai.use')) items.push({ label: `לשאול את העוזר: "${q}"`, sub: 'AI', run: () => ctx.openAssistant?.({ prompt: q, autoSend: true }) });
    pos = Math.min(pos, Math.max(0, items.length - 1));
    // the students' list still on its way (a first search on a weak connection): said in its place, not a row to choose
    const waiting = all === null && nameQ ? el('li', { class: 'gs-wait muted', role: 'presentation' }, icon('clock', { size: 18 }), el('span', {}, 'טוען תלמידים…')) : null;
    list.replaceChildren(...(waiting ? [waiting] : []), ...items.slice(0, SEARCH_ROWS).map((it, i) => el('li', { role: 'option', 'aria-selected': String(i === pos), class: i === pos ? 'on' : '', 'data-student-id': it.s?.id,
      onclick: () => { done(); it.run(); } }, it.s ? avatar(it.s, { size: 26 }) : icon(it.icon ?? (it.sub === 'AI' ? 'sparkles' : 'plus'), { size: 18 }), el('span', {}, it.label), it.sub ? el('small', { class: 'muted' }, it.sub) : null)));
    list.querySelector('li.on')?.scrollIntoView?.({ block: 'nearest' });
  };
  box.addEventListener('input', () => { pos = 0; draw(); });
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { pos = Math.min(items.length - 1, pos + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { pos = Math.max(0, pos - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[pos]) { e.preventDefault(); const it = items[pos]; done(); it.run(); }
    else if (e.key === 'Escape') done();
  });
  document.body.append(overlay);
  draw();
  box.focus();
  studentsIndex().then(found => { all = found; if (overlay.isConnected) draw(); });
}
ctx.openSearch = openSearch;
