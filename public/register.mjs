// מסך הרישום (טאבלט קודם כל). הכללים: docs/ux-spec.md, סעיף 4.2.
// לחיצה על תלמיד שטרם נרשם = נוכח (או איחור אחרי זמן האיחור). לחיצה על תלמיד שכבר נרשם לא משנה כלום.
// לחיצה על התמונה רושמת בדיוק כמו לחיצה על השם. לחיצה ארוכה / ימנית (על השם או על התמונה) פותחת חלונית אחת
// שבה גם התמונה המוגדלת וגם האפשרויות: איחור, חיסור, אישור וניקוי.
import { el, api, icon, button, toast, dialog, confirmDialog, field, select, input, textarea, hebrewDatePicker, statusPill, emptyState,
  loadPref, savePref, hebrewDate, timeHM, REASONS, avatar, photoUrl } from './ui.mjs';
import { kvGet, kvSet, recordMark, localMarksFor, mergeServerMarks, allQueued } from './offline.mjs';
import { todayIso } from './hebrew.mjs';
import { noteEnabled, setNoteEnabled, updateStatusNote, clearStatusNote } from './status-note.mjs';
import { ctx } from './ctx.mjs';
import { setParams, param } from './nav.mjs';
import { nameMatches } from './names.mjs';
import { openDeclaration, doneButton, flushDeclarations } from './declaration.mjs';
import { appIsPhone } from './native.mjs';

const LONG_PRESS_MS = 500;
const SETTLE_MS = 1400;          // כמה זמן אחרי הלחיצה האחרונה הנרשמים יורדים לתחתית (לא זזים בזמן רישום רצוף)
const S = {
  userId: null,             // the user the state below belongs to (round 21: a shared tablet switches users without a reload)
  roster: null, slotKey: null, group: loadPref('regGroup', 'all'), show: 'all', sort: loadPref('regSort', 'last'), query: '',
  size: loadPref('regSize', 3), sink: loadPref('regSink', false), yeshivaHeads: loadPref('regYeshivaHeads', true), folded: loadPref('regFolded', matchMedia('(max-width: 700px)').matches), marks: new Map(), hintShownAt: 0,
  sunk: new Set(), lockUntil: 0, settleTimer: null, pointerDown: false,
  signedLocal: [], doneCtl: null,          // הצהרות שנחתמו במכשיר הזה, והכפתור "סיימתי לרשום"
  mineLocal: new Set(),                    // round 23: `${date}|${sederId}|${groupId}` the user marked on this device (also still waiting to be sent)
};

export async function render() {
  ctx.setTitle('רישום נוכחות');
  if (!ctx.device) return renderEnroll();
  // round 21: another user signed in on this tablet: nothing of the previous user's list, group or view stays
  if (S.userId !== (ctx.me?.id ?? null)) resetForUser();
  // המצב נקרא מהכתובת (קישור לתצוגה מסוימת), ואם אין: מההעדפות של המשתמש
  if (param('group')) S.group = param('group');
  if (['all', 'unmarked', 'marked'].includes(param('show'))) S.show = param('show');
  if (['last', 'first', 'yeshiva'].includes(param('sort'))) S.sort = param('sort');
  if (param('seder')) S.slotKey = param('seder');
  if (param('sink')) S.sink = param('sink') === '1';
  S.query = param('q') ?? '';
  ctx.onMarksChanged = async () => { if (document.getElementById('reg')) { const slot = currentSlot(); S.marks = await localMarksFor(slot.date, slot.sederId); drawCards(); } };
  // per registrar (round 11): registrars saved on one tablet switch offline, each with the list he is allowed to see
  // round 12: no fallback to the old shared key, which may hold another registrar's list
  S.roster ??= ctx.me?.id ? await kvGet(rosterKey()) : null;
  // offline first (round 13): the saved list shows now and the server's copy comes in the background, so a slow network or a
  // tablet that just went offline never holds the screen. Only a device with no list at all waits for the server.
  if (S.roster) { draw(); refresh(); }
  else {
    ctx.main.replaceChildren(el('div', { class: 'page' }, el('div', { class: 'skeleton', 'aria-busy': 'true' }, Array.from({ length: 8 }, () => el('span', { class: 'sk-line' })))));
    await refresh();
    if (!S.roster) {
      ctx.main.replaceChildren(emptyState('wifiOff', 'אין עדיין רשימת תלמידים במכשיר', 'צריך חיבור לאינטרנט פעם אחת כדי להוריד אותה. אחר כך המסך יעבוד גם בלי חיבור.', button('נסה שוב', () => render(), { variant: 'primary' })));
    }
  }
  clearInterval(S.timer);
  let ticks = 0;
  S.timer = setInterval(() => {
    if (!document.getElementById('reg')) { clearInterval(S.timer); return; }
    updateMeta();
    // רישומים שנעשו במקום אחר (טאבלט אחר, תיקון מהמחשב, סנכרון מדעתא) מופיעים כאן בתוך חצי דקה, בלי לצאת מהמסך
    if (++ticks % 6 === 1) pollRoster();
  }, 5_000);
}

/** the saved student list of the signed-in registrar */
const rosterKey = () => `roster:${ctx.me?.id}`;

/** a new user on this device: the screen state starts again from his own preferences */
function resetForUser() {
  Object.assign(S, { userId: ctx.me?.id ?? null, roster: null, slotKey: null, group: loadPref('regGroup', 'all'), show: 'all', sort: loadPref('regSort', 'last'), query: '',
    size: loadPref('regSize', 3), sink: loadPref('regSink', false), yeshivaHeads: loadPref('regYeshivaHeads', true), folded: loadPref('regFolded', matchMedia('(max-width: 700px)').matches),
    marks: new Map(), sunk: new Set(), signedLocal: [], mineLocal: new Set() });
  rosterTag = null;
}

/** בדיקה שקטה מול השרת. אם שום דבר לא השתנה התשובה ריקה (304) והמסך לא נוגעים בו. */
let rosterTag = null;
async function pollRoster() {
  flushDeclarations().catch(() => {});       // הצהרות שנחתמו בלי חיבור
  if (!navigator.onLine || document.hidden || document.querySelector('dialog[open]')) return;
  try {
    const res = await fetch('/api/roster', { credentials: 'same-origin', headers: rosterTag ? { 'if-none-match': rosterTag } : {} });
    if (res.status === 401) { ctx.signedOut?.(); return; }      // נותק מרחוק ("יציאה מכל המכשירים"): יוצא עכשיו, הרישומים שבתור נשלחים
    if (res.status === 304 || !res.ok) return;
    rosterTag = res.headers.get('etag');
    const roster = await res.json();
    await mergeServerMarks(roster.marks);
    const approvalsChanged = JSON.stringify(roster.approvals) !== JSON.stringify(S.roster?.approvals);
    const listChanged = roster.students.length !== S.roster?.students.length || roster.slots.length !== S.roster?.slots.length;
    S.roster = withExtraDays(roster);
    await kvSet(rosterKey(), roster);
    if (!document.getElementById('reg')) return;
    if (listChanged) { draw(); return; }
    const slot = currentSlot();
    const next = await localMarksFor(slot.date, slot.sederId);
    const same = next.size === S.marks.size && [...next].every(([id, m]) => { const cur = S.marks.get(id); return cur && cur.status === m.status && (cur.lateMinutes ?? null) === (m.lateMinutes ?? null); });
    if (!same || approvalsChanged) { S.marks = next; drawCards(); updateCounters(); }
  } catch { /* אין חיבור כרגע */ }
}

async function refresh() {
  try {
    const roster = await api('GET', '/api/roster');
    await mergeServerMarks(roster.marks);
    S.roster = withExtraDays(roster);
    await kvSet(rosterKey(), roster);
    prefetchPhotos(roster.students);
    if (document.getElementById('reg') || !ctx.main.querySelector('.scard')) draw();
  } catch { /* אופליין: ממשיכים עם מה ששמור */ }
}

/** שומר את התמונות הקטנות במכשיר, כדי שיוצגו גם בלי אינטרנט. תמונה שהתחלפה (גרסה חדשה) יורדת מחדש, והישנה נמחקת. */
async function prefetchPhotos(students) {
  if (!navigator.onLine || !('caches' in window)) return;
  try {
    const urls = students.map(s => photoUrl(s)).filter(Boolean);
    const wanted = new Set(urls.map(u => new URL(u, location.origin).href));
    const cache = await caches.open('rishum-photos-v1');
    for (const req of await cache.keys()) if (!wanted.has(req.url) && !req.url.includes('size=full')) await cache.delete(req);
    let i = 0;
    const worker = async () => {
      while (i < urls.length) {
        const u = urls[i++];
        if (await cache.match(u)) continue;
        try { const r = await fetch(u, { credentials: 'same-origin' }); if (r.ok) await cache.put(u, r); } catch { /* ננסה בפעם הבאה */ }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  } catch { /* אין מטמון במכשיר הזה */ }
}

// ===== רישום מכשיר =====
function renderEnroll() {
  if (!ctx.can('devices.manage') && !(ctx.can('attendance.mark') && ctx.feature('self_enroll'))) {
    ctx.main.replaceChildren(el('div', { class: 'page' }, emptyState('tablet', 'המכשיר הזה עדיין לא רשום',
      'כדי לרשום נוכחות מהמכשיר, מנהל צריך להיכנס בו פעם אחת ולבחור "רישום המכשיר" (רישום עצמי של מכשירים כבוי בהגדרות). זה נעשה פעם אחת בלבד לכל מכשיר.')));
    return;
  }
  // the phone app: the name its own enrollment gives ("טלפון: <the user> (<the model>)"), not "טאבלט"
  const phone = appIsPhone();
  const label = input({ value: phone ? ctx.phoneLabel() : 'טאבלט ', required: true, maxlength: 60 });
  // רישום מחדש: אם המכשיר כבר נרשם בעבר (בכתובת אחרת, או לפני ניקוי הדפדפן), בוחרים אותו והרישום הישן מוחלף
  const replace = select([['', 'מכשיר חדש']], { 'aria-label': 'מכשיר קיים' });
  // APK 1.6.2: the old registration is revoked (src/server.mjs); an app still holding it elsewhere sends first, then deletes
  const replaceField = field('המכשיר כבר נרשם בעבר?', replace, { hint: 'בחירה במכשיר קיים מחליפה את הרישום הישן שלו (אותו שם), במקום ליצור שורה כפולה. הרישום הישן מבוטל: אם הוא שייך למכשיר אחר שמותקנת בו האפליקציה (מגרסה 1.6.2), היא תנסה קודם לשלוח את מה שממתין בו, ואחר כך תמחק ממנו את הנתונים שנשמרו בו (בטאבלט: כולל הרישומים של כל הרושמים בו).' });
  replaceField.hidden = true;
  api('GET', '/api/devices/mine').then(r => { if (!r.devices.length) return; replace.append(...r.devices.map(d => el('option', { value: d.id, 'data-label': d.label }, `רישום מחדש: ${d.label}`))); replaceField.hidden = false; }).catch(() => {});
  replace.addEventListener('change', () => { label.disabled = !!replace.value; });
  // id: the enrollment draws the screen again only while this form is shown (public/app.mjs, enrollDevice), also at / where
  // the register screen is a registrar's home
  ctx.main.replaceChildren(el('div', { class: 'page', id: 'device-enroll', style: { maxWidth: '560px' } },
    el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'רישום המכשיר'),
      el('p', { class: 'page-sub' }, phone ? 'פעם אחת לכל טלפון' : 'פעם אחת לכל טאבלט'))),
    ctx.deviceGone ? el('p', { class: 'notice' }, icon('alert'), ctx.deviceGone === 'revoked' ? 'הרישום של המכשיר הזה בוטל על ידי מנהל. אפשר לרשום אותו מחדש כאן.' : 'המכשיר הזה כבר לא מוכר למערכת. אפשר לרשום אותו מחדש כאן.') : null,
    el('div', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '14px' } },
      el('p', { style: { margin: 0 } }, 'המכשיר ייצור מפתח חתימה שלא ניתן להוציא ממנו. כל רישום נוכחות ייחתם בו, כך שהמערכת תדע שהרישום הגיע ממכשיר מהימן, גם אם הוא נשלח אחרי יציאה מהחשבון.'),
      replaceField,
      field('שם המכשיר', label, { hint: phone ? 'כך הטלפון יופיע ברשימת המכשירים' : 'למשל "טאבלט חדר אוכל"', required: true }),
      el('div', { class: 'form-actions' }, button('רישום המכשיר', async () => {
        try {
          // the same enrollment as the phone app's own after the first sign-in (public/app.mjs): in the phone app, a phone
          // (kind 'phone') whose app key is bound right after, so a phone enrolled by hand is in the mesh too. If the phone's own
          // enrollment is on its way, this waits for it and enrolls nothing more; the screen is drawn again there.
          const replacing = replace.value ? replace.selectedOptions[0]?.dataset.label ?? '' : '';
          const d = await ctx.enrollDevice({ label: label.value, replaceDeviceId: replace.value });
          // the device was registered meanwhile (the phone app's own enrollment): the earlier registration the user chose was not
          // replaced and stays active. Said plainly; revoking it is a manager's choice (it cannot be undone)
          if (d.already && replacing) {
            toast(`המכשיר כבר נרשם בשם "${d.label}", ולכן "${replacing}" לא הוחלף ונשאר רשום. ${ctx.can('devices.manage') ? 'אפשר' : 'מנהל יכול'} לבטל אותו במסך הטאבלטים.`, { duration: 15_000 });
          } else toast(`המכשיר "${d.label}" נרשם. עכשיו אפשר לרשום.`);
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary', size: 'lg', iconName: 'tablet' }))))));
}

// ===== עזרים =====
const windowMinutes = () => S.roster?.registrationWindow ?? { mode: 'after_end', minutes: 10 };
/** חלון הרישום לסדר ולקבוצה (כלל מדויק: סדר+קבוצה, סדר, קבוצה, ואז ההגדרה הכללית). השרת בודק אותו דבר לכל תלמיד. */
const windowOf = (sederId, groupId) => {
  const rules = S.roster?.registrationWindowRules ?? [];
  const hit = rules.find(r => r.sederId === sederId && r.groupId === groupId) ?? rules.find(r => r.sederId === sederId && r.groupId === '*') ?? rules.find(r => r.sederId === '*' && r.groupId === groupId);
  return hit ?? windowMinutes();
};
const closesAt = slot => {
  const groups = S.group && S.group !== 'all' ? [S.group] : [...new Set((S.roster?.students ?? []).map(s => s.groupId).filter(Boolean))];
  const ends = (groups.length ? groups : ['*']).map(g => { const w = windowOf(slot.sederId, g); return (w.mode === 'from_start' ? Date.parse(slot.startsAt) : Date.parse(slot.endsAt)) + w.minutes * 60_000; });
  return Math.max(...ends);
};
// lateAfterMinutes שלילי = "אף פעם": לחיצה תמיד רושמת "נוכח", ואיחור נרשם רק ידנית בחלונית
// זמן האיחור של הקבוצה (אם המשגיח קבע) גובר על זמן האיחור של הסדר
// מתי איחור, מהפרטני לכללי: הקבוצה בסדר הזה (המשגיח קובע), הקבוצה, הסדר, ההגדרה הכללית
const groupOf = groupId => S.roster?.groups?.find(g => g.id === groupId);
const groupLate = (groupId, sederId) => groupOf(groupId)?.lateBySeder?.[sederId] ?? groupOf(groupId)?.lateAfterMinutes ?? null;
const lateMinutesFor = (slot, groupId) => groupLate(groupId, slot.sederId) ?? slot.lateAfterMinutes ?? 15;
const lateAt = (slot, groupId) => (lateMinutesFor(slot, groupId) < 0 ? Infinity : Date.parse(slot.startsAt) + lateMinutesFor(slot, groupId) * 60_000);
// השעון המתוקן לפי השרת (הפער נמדד בכל סנכרון), כדי ששעון טאבלט שגוי לא ישנה את חישוב האיחור
let clockOffset = 0;
kvGet('clockOffsetMs').then(v => { clockOffset = Number(v) || 0; }).catch(() => {});
const nowMs = () => Date.now() + clockOffset;
const minutesSinceStart = (slot, at = nowMs()) => Math.max(0, Math.floor((at - Date.parse(slot.startsAt)) / 60_000));
const weekday = iso => new Date(iso + 'T12:00:00Z').getUTCDay();

function approvalCovers(a, date, order) {
  if (a.recurrenceWeekdays?.length) {
    const until = a.recurrenceUntil ?? a.endsOn;
    return date >= a.startsOn && date <= until && a.recurrenceWeekdays.includes(weekday(date)) && order >= a.startOrder && order <= a.endOrder;
  }
  const afterStart = date > a.startsOn || (date === a.startsOn && order >= a.startOrder);
  const beforeEnd = date < a.endsOn || (date === a.endsOn && order <= a.endOrder);
  return afterStart && beforeEnd;
}

/** ימים קודמים שנטענו במסך (תיקון לאחור): נשמרים גם כשהרשימה מתרעננת מהשרת */
const extraDays = new Map();
function withExtraDays(roster) {
  if (!roster || !extraDays.size) return roster;
  const have = new Set(roster.slots.map(s => `${s.date}|${s.sederId}`));
  const haveAppr = new Set(roster.approvals.map(a => a.id));
  const knownStudents = new Set(roster.students.map(s => s.id));
  for (const day of extraDays.values()) {
    for (const sl of day.slots) if (!have.has(`${sl.date}|${sl.sederId}`)) roster.slots.push(sl);
    for (const a of day.approvals) if (!haveAppr.has(a.id)) { roster.approvals.push(a); haveAppr.add(a.id); }
    // תלמיד שעזב מאז: מוצג רק כשבוחרים את אותו יום
    for (const st of day.students) if (!knownStudents.has(st.id)) { roster.students.push({ ...st, onlyOn: day.date }); knownStudents.add(st.id); }
  }
  return roster;
}
/** טוען יום קודם (אדמין, מנהל, משגיח) ועובר לסדר הראשון שלו */
async function openPastDay(date) {
  try {
    const day = await api('GET', `/api/roster/day?date=${date}`);
    extraDays.set(date, day);
    await mergeServerMarks(day.marks);
    withExtraDays(S.roster);
    const first = day.slots.filter(sl => !sl.cancelled).sort((a, b) => a.order - b.order)[0];
    if (!first) { toast(`ב־${hebrewDate(date, { weekday: true })} לא היו סדרים.`, { kind: 'error' }); return; }
    S.slotKey = `${first.date}|${first.sederId}`;
    draw();
  } catch (error) { toast(error.message, { kind: 'error' }); }
}

/**
 * The day the screen works on. The saved list carries the day it was downloaded on (roster.today) and the slots of the coming week
 * (src/store.mjs rosterFor). A list saved on an earlier day (a tablet that was offline overnight, or the first draw before the
 * server's copy comes in) would otherwise show that earlier day: its last seder, "closed, view only", in the middle of today's
 * seder. So the device's own date (New York) wins when it is later and the saved list has slots for it; the tablets' clocks
 * are kept by the network (the marks' device times match the server's to a second or two).
 */
function rosterToday() {
  const r = S.roster;
  const device = todayIso();
  return device > r.today && r.slots.some(s => s.date === device) ? device : r.today;
}
function slots() {
  const r = S.roster;
  const today = rosterToday();
  return r.slots.filter(s => !s.cancelled && (s.date === today || (ctx.can('attendance.fix_past') && s.date < today)))
    .sort((a, b) => (a.date + String(a.order).padStart(3, '0')).localeCompare(b.date + String(b.order).padStart(3, '0')));
}
function currentSlot() {
  const chosen = slots().find(s => `${s.date}|${s.sederId}` === S.slotKey);
  return chosen ?? autoSlot();
}
/** הסדר שהמערכת בוחרת לבד: הסדר שהרישום שלו פתוח עכשיו, או הבא אחריו */
function autoSlot() {
  const list = slots();
  const now = Date.now();
  const day = rosterToday();
  const today = list.filter(s => s.date === day);
  return today.find(s => now >= Date.parse(s.startsAt) && now <= closesAt(s))
    ?? today.find(s => Date.parse(s.startsAt) > now) ?? today.at(-1) ?? list.at(-1);
}
function editable(slot) {
  if (ctx.can('attendance.fix_past')) return true;
  const now = Date.now();
  return now >= Date.parse(slot.startsAt) && now <= closesAt(slot);
}
// round 15: who may know about approvals and suspensions (the server sends neither to a registrar; the screen also drops the words)
const seesApprovals = () => ctx.can('approvals.create') || ctx.can('students.view_full');
const approvedSet = slot => new Set(S.roster.approvals.filter(a => approvalCovers(a, slot.date, slot.order)).flatMap(a => a.studentIds));
const photoEl = (s, size = 56) => avatar(s, { size, zoom: true, className: 'photo' });
const PHOTO_SIZE = { 0: 26, 1: 40, 2: 48, 3: 58, 4: 72, 5: 92 };   // 0 = תצוגה מצומצמת: שם ותמונה קטנה בלבד
const isDone = (id, appr) => S.marks.has(id) || appr.has(id);

/** "יום אחר": בחירת תאריך עברי לתיקון לאחור, בלי הגבלת זמן (אדמין, מנהל, משגיח) */
function pastDayButton(slot) {
  return button('יום אחר', () => {
    const picker = hebrewDatePicker({ value: slot.date, max: rosterToday(), label: 'תאריך' });
    const d = dialog({ title: 'רישום ליום קודם', size: 'sm', body: el('div', { class: 'form-stack' }, field('תאריך', picker),
      el('p', { class: 'muted', style: { margin: 0 } }, 'אפשר לתקן רישום לכל תאריך עד היום. אחרי הפתיחה בוחרים את הסדר ברשימה.')),
      actions: [button('פתיחה', () => { if (!picker.value) return; d.close(); openPastDay(picker.value); }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }, { variant: 'quiet', iconName: 'calendar', size: 'sm' });
}

// ===== ציור המסך =====
/**
 * רושם שעוד לא קבע לעצמו קוד אישי לטאבלטים: הודעה במסך הרישום עם כפתור שקובע אותו במקום (בלי לחפש ב"החשבון שלי").
 * נבדק פעם אחת לכל רושם, רק כשיש אינטרנט. מי שנכנס בטאבלט בקוד כבר יש לו קוד, ולכן לא רואה את ההודעה.
 */
let ownCode = null, ownCodeUser = null;   // null = עוד לא נבדק, true / false = יש / אין (לרושם שמחובר עכשיו)
function ownCodeNote() {
  // round 16: after the admin's switch the general prompt (app.mjs personalCodePrompt) covers everyone; this note stays for registrars before it
  if (ctx.me?.role !== 'registrar' || ctx.me.personalCode?.all) return null;
  if (ownCodeUser !== ctx.me.id) { ownCodeUser = ctx.me.id; ownCode = null; }
  if (ownCode === true) return null;
  const note = el('p', { class: 'notice own-code-note', hidden: ownCode !== false }, icon('key'), 'עוד לא קבעת קוד אישי. עם הקוד נכנסים בכל טאבלט של הישיבה בבחירת השם, גם בלי אינטרנט. ',
    button('קביעת קוד אישי', async () => {
      const { tabletCodeSection } = await import('./tablet-code.mjs');
      const d = dialog({ title: 'הקוד האישי שלי', body: tabletCodeSection({ user: ctx.me, self: true }), actions: [button('סגירה', async () => {
        d.close();
        try { ownCode = (await api('GET', '/api/tablet-code')).set === true; } catch { /* בלי אינטרנט: נשאר כמו שהיה */ }
        note.hidden = ownCode !== false;
      }, { variant: 'primary' })] });
    }, { variant: 'secondary', size: 'sm' }));
  if (ownCode === null && navigator.onLine !== false) {
    api('GET', '/api/tablet-code').then(r => { ownCode = r.set === true; note.hidden = ownCode !== false; }).catch(() => {});
  }
  return note;
}

/**
 * Round 22 (the user): a registrar has no dashboard, so its greeting is here, as on the dashboard: "שלום," and his full name exactly as typed in his user
 * settings (the dashboard's rule). From the saved user, so offline too. Other roles have the dashboard's greeting: nothing here.
 * APK 1.6.2: whoever has no side menu (a registrar) gets the Hebrew date here too, under the greeting. It shows only where the top
 * bar has no room for it (in the app's top bar under 400px, anywhere under 340px: app.css .reg-date); the side menu has its own.
 */
function hello() {
  const name = ctx.me?.role === 'registrar' ? String(ctx.me.name ?? '').trim() : '';
  const today = todayIso();
  const date = ctx.can('students.view_full') ? null : el('p', { class: 'reg-date' }, hebrewDate(today, { weekday: true }));
  if (!name && !date) return null;
  return el('div', { class: 'reg-head' }, name ? el('p', { class: 'reg-hello' }, `שלום, ${name}`) : null, date);
}

async function draw() {
  const list = slots();
  if (!list.length) {
    ctx.main.replaceChildren(el('div', { class: 'page' }, hello(), emptyState('calendar', 'אין היום סדרים לרישום', 'אם זו טעות, בדוק את זמני הסדרים בהגדרות.')));
    return;
  }
  const slot = currentSlot();
  S.slotKey = `${slot.date}|${slot.sederId}`;
  S.marks = await localMarksFor(slot.date, slot.sederId);
  await loadMineLocal();
  const apprNow = approvedSet(slot);
  S.sunk = new Set(S.roster.students.filter(x => isDone(x.id, apprNow)).map(x => x.id));
  clearTimeout(S.settleTimer);
  const isAuto = slot === autoSlot();
  setParams({ group: S.group === 'all' ? null : S.group, show: S.show === 'all' ? null : S.show, sort: S.sort === 'last' ? null : S.sort,
    seder: isAuto ? null : S.slotKey, sink: S.sink ? 1 : null, q: S.query || null });

  const sederSelect = el('select', { id: 'seder-select', 'aria-label': 'בחירת סדר', onchange: e => { S.slotKey = e.target.value; draw(); } },
    list.map(s => el('option', { value: `${s.date}|${s.sederId}`, selected: `${s.date}|${s.sederId}` === S.slotKey },
      `${s.date === rosterToday() ? '' : hebrewDate(s.date, { style: 'short' }) + ' · '}${s.name} · ${timeHM(s.startsAt)}–${timeHM(s.endsAt)}`)));
  // קיפול החלק העליון: נשארת שורה אחת דקה (הסדר והמונים) שנצמדת לראש המסך, וכל השאר מתפנה לתלמידים
  const foldBtn = el('button', { class: 'icon-btn fold-btn', type: 'button', 'aria-pressed': String(S.folded), 'aria-label': 'קיפול החלק העליון', title: 'קיפול / פתיחה של החלק העליון',
    onclick: () => { S.folded = !S.folded; savePref('regFolded', S.folded); foldBtn.setAttribute('aria-pressed', String(S.folded)); document.getElementById('reg')?.classList.toggle('folded', S.folded); } }, icon('chevronDown'));
  const declaration = S.roster.declaration;
  // ההצהרה נדרשת רק מרושם (בטאבלט הרישום). אדמין, מנהל, משגיח ורב כיתה רושמים בלי הצהרה.
  const declarationOn = declaration && (declaration.mode !== 'off' || Object.values(declaration.required ?? {}).some(Boolean));
  S.doneCtl = declarationOn && ctx.me?.role === 'registrar' ? doneButton({ onClick: () => openDeclaration({ slot: currentSlot(), config: S.roster.declaration, marked: markedCount(),
    groups: declarationGroups(), defaultGroup: S.group !== 'all' ? S.group : declarationGroups().sort((a, b) => b.marked - a.marked)[0]?.id ?? null,
    lastName: loadPref('regRegistrar', '') || ctx.me?.name || '', onSigned: d => { savePref('regRegistrar', d.registrar); S.signedLocal.push(d); if (!S.roster.declaration.names.includes(d.registrar)) S.roster.declaration.names.push(d.registrar); updateDone(); } }) }) : null;
  const bar = el('section', { class: 'seder-bar', 'aria-label': 'הסדר הנוכחי' },
    el('div', { class: 'seder-row' },
      el('div', { class: 'seder-pick' }, el('div', { class: 'seder-pick-row' }, sederSelect, ctx.can('attendance.fix_past') ? pastDayButton(slot) : null), el('div', { class: 'seder-meta', id: 'seder-meta' })),
      el('div', { class: 'counters', id: 'counters' }), S.doneCtl?.node, foldBtn),
    el('p', { class: 'notice notice-warn sign-note', id: 'sign-note', hidden: true }, icon('alert'), 'בסיום הרישום: ללחוץ "סיימתי לרשום" ולחתום. סדר בלי הצהרה לא נספר.'));

  // round 21: only the user's own groups (the groups of the students he may see), and "כל הקבוצות" only with more than one
  const own = S.roster.groups.filter(g => S.roster.students.some(s => s.groupId === g.id));
  const groups = own.length > 1 ? [{ id: 'all', name: 'כל הקבוצות' }, ...own] : own;
  if (!groups.some(g => g.id === S.group)) S.group = own.length === 1 ? own[0].id : 'all';
  // כותרות ישיבות במיון לפי ישיבה: אפשר להסתיר (הבחירה נשמרת למשתמש)
  const headsChip = el('button', { class: 'chip', type: 'button', hidden: S.sort !== 'yeshiva', 'aria-pressed': String(S.yeshivaHeads), title: 'כותרת עם שם הישיבה מעל התלמידים של כל ישיבה',
    onclick: () => { S.yeshivaHeads = !S.yeshivaHeads; savePref('regYeshivaHeads', S.yeshivaHeads); headsChip.setAttribute('aria-pressed', String(S.yeshivaHeads)); drawCards(); } }, 'כותרות ישיבות');
  const tools = el('section', { class: 'reg-tools', 'aria-label': 'סינון ומיון' },
    el('div', { class: 'search' }, icon('search'), el('input', { class: 'input', id: 'reg-q', type: 'search', placeholder: 'חיפוש לפי שם…', 'aria-label': 'חיפוש תלמיד', value: S.query,
      oninput: e => { S.query = e.target.value; setParams({ q: S.query || null }); drawCards(); } })),
    el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצה' }, groups.map(g => el('button', { class: 'chip', 'aria-pressed': String(S.group === g.id),
      onclick: () => { S.group = g.id; savePref('regGroup', g.id); draw(); } }, g.name))),
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' }, [['all', 'הכל'], ['unmarked', 'טרם נרשמו'], ['marked', 'נרשמו']].map(([k, t]) =>
      el('button', { 'aria-pressed': String(S.show === k), onclick: () => { S.show = k; draw(); } }, t))),
    el('select', { class: 'input', 'aria-label': 'מיון', onchange: e => { S.sort = e.target.value; savePref('regSort', S.sort); headsChip.hidden = S.sort !== 'yeshiva'; drawCards(); } },
      [['last', 'לפי שם משפחה'], ['first', 'לפי שם פרטי'], ['yeshiva', 'לפי ישיבה']].map(([v, t]) => el('option', { value: v, selected: S.sort === v }, t))),
    headsChip,
    el('button', { class: 'chip', type: 'button', 'aria-pressed': String(S.sink), title: 'מי שנרשם יורד לתחתית הרשימה, ולמעלה נשארים רק מי שטרם נרשמו',
      onclick: () => { S.sink = !S.sink; savePref('regSink', S.sink); draw(); } }, icon('arrowDown', { size: 16 }), 'נרשמו למטה'),
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'גודל כרטיסים' },
      el('button', { 'aria-label': 'כרטיסים קטנים יותר', title: 'קטן יותר (עד תצוגה מצומצמת: שם ותמונה בלבד)', onclick: () => setSize(-1) }, icon('minus', { size: 18 })),
      el('button', { 'aria-label': 'כרטיסים גדולים יותר', onclick: () => setSize(1) }, icon('plus', { size: 18 }))),
    'Notification' in window && 'serviceWorker' in navigator ? noteButton() : null);

  const cards = el('section', { class: `cards size-${S.size}`, id: 'cards', 'aria-label': 'תלמידים', 'aria-describedby': 'reg-help' });
  const foot = el('div', { class: 'reg-foot' },
    el('p', { id: 'reg-help', style: { margin: 0 } }, `לחיצה על השם או על התמונה: רישום נוכחות. לחיצה ארוכה (או לחיצה ימנית במחשב): תמונה מוגדלת, איחור, חיסור${ctx.can('approvals.create') ? ', אישור' : ''} וניקוי.`),
    editable(slot) ? button('סמן את כל הנותרים כחסרים', () => markRestAbsent(), { variant: 'secondary', iconName: 'x' }) : null);
  ctx.main.replaceChildren(el('div', { class: `reg${S.folded ? ' folded' : ''}`, id: 'reg' }, hello(), bar, tools, ownCodeNote(),
    (S.drawnEditable = `${slot.date}|${slot.sederId}|${editable(slot)}`, !editable(slot)) ? el('p', { class: 'notice' }, icon('clock'), Date.now() < Date.parse(slot.startsAt) ? `הרישום לסדר הזה ייפתח ב־${timeHM(slot.startsAt)}.` : 'הרישום לסדר הזה נסגר. אפשר לצפות בלבד.') : null,
    cards, foot));
  drawCards();
  updateMeta();
}

/** התראת מצב קבועה ושקטה (בנייד): מחובר / אופליין וכמה ממתינים / מעלה עם התקדמות / סונכרן / שגיאה עם קוד */
function noteButton() {
  const b = el('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', title: 'התראה שקטה וקבועה במכשיר שמראה אם המערכת מחוברת וכמה רישומים ממתינים להעלאה' }, icon('bell', { size: 16 }), 'התראת מצב');
  noteEnabled().then(on => b.setAttribute('aria-pressed', String(on && Notification.permission === 'granted')));
  // בטאבלט של רושם: אם עוד לא ניתנה הרשאה להתראות, הכפתור בולט ומזמין להפעיל (הדפדפן דורש לחיצה של המשתמש)
  ctx.statusNoteDefault?.().then(state => {
    if (state === 'on') b.setAttribute('aria-pressed', 'true');
    if (state === 'ask') { b.classList.add('attention'); b.lastChild.textContent = 'הפעלת התראת מצב'; }
  });
  b.addEventListener('click', async () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    const reg = await navigator.serviceWorker.ready;
    if (!on) { await setNoteEnabled(false); await clearStatusNote(reg); b.setAttribute('aria-pressed', 'false'); toast('התראת המצב כובתה'); return; }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') { toast('הדפדפן לא מאפשר התראות לאתר הזה. אפשר לשנות בהגדרות האתר בדפדפן.', { kind: 'error', duration: 9000 }); return; }
    await setNoteEnabled(true);
    await kvSet('statusNoteState', {});
    await updateStatusNote(reg, { online: navigator.onLine });
    b.setAttribute('aria-pressed', 'true'); b.classList.remove('attention'); b.lastChild.textContent = 'התראת מצב';
    toast('התראת המצב הופעלה: שקטה, קבועה (חוזרת אם מחליקים אותה), ומתעדכנת לבד.');
  });
  return b;
}

function visibleStudents() {
  const q = S.query.trim();
  const slot = currentSlot();
  const appr = approvedSet(slot);
  const onDate = currentSlot()?.date;
  return S.roster.students.filter(x => !x.onlyOn || x.onlyOn === onDate)
    .filter(s => S.group === 'all' || s.groupId === S.group)
    .filter(s => !q || nameMatches(s.name, q))
    .filter(s => S.show === 'all' || (S.show === 'marked') === (S.marks.has(s.id) || appr.has(s.id)))
    .sort((a, b) => (S.sink ? (S.sunk.has(a.id) - S.sunk.has(b.id)) : 0) || (a.suspended - b.suspended) || (S.sort === 'first' ? a.firstName.localeCompare(b.firstName, 'he') || a.name.localeCompare(b.name, 'he')
      : S.sort === 'yeshiva' ? (a.yeshiva ?? '').localeCompare(b.yeshiva ?? '', 'he') || a.name.localeCompare(b.name, 'he') : a.name.localeCompare(b.name, 'he')));
}

/**
 * The heading of the bottom part ("נרשמו למטה"): the students of the current view that already have a mark or an approval,
 * split the same way as the counters at the top, so the numbers always agree.
 */
function sunkLabel(done, appr) {
  const st = id => S.marks.get(id)?.status;
  const present = done.filter(x => st(x.id) === 'present' || st(x.id) === 'late').length;
  const absent = done.filter(x => st(x.id) === 'absent').length;
  const approved = done.filter(x => !S.marks.has(x.id) && appr.has(x.id)).length;
  S.sunkVisible = done.length;
  return [`נרשמו ${present}`, approved ? `באישור ${approved}` : null, absent ? `סומנו חסרים ${absent}` : null].filter(Boolean).join(' · ');
}

function drawCards() {
  const host = document.getElementById('cards');
  if (!host) return;
  const slot = currentSlot();
  const appr = approvedSet(slot);
  const canEdit = editable(slot);
  const list = visibleStudents();
  if (!list.length) {
    host.replaceChildren(el('div', { style: { gridColumn: '1 / -1' } }, emptyState('search', S.query ? 'לא נמצא תלמיד בשם הזה' : 'אין תלמידים להצגה', S.show !== 'all' ? 'נסה לבחור "הכל".' : null)));
    return;
  }
  const size = PHOTO_SIZE[S.size] ?? 58;
  const nodes = [];
  let dividerDone = false;
  // במיון לפי ישיבה: כותרת מעל התלמידים של כל ישיבה, עם מספרם. החלק של "נרשמו למטה" והמושעים (שבסוף הרשימה) מקבלים כותרות משלהם.
  const heads = S.sort === 'yeshiva' && S.yeshivaHeads;
  const part = s => `${S.sink && S.show === 'all' && S.sunk.has(s.id) ? 1 : 0}|${s.suspended ? 1 : 0}|${s.yeshiva ?? ''}`;
  const partCount = new Map();
  if (heads) for (const s of list) partCount.set(part(s), (partCount.get(part(s)) ?? 0) + 1);
  let lastPart = null;
  for (const s of list) {
    if (S.sink && S.show === 'all' && !dividerDone && S.sunk.has(s.id)) {
      dividerDone = true;
      nodes.push(el('div', { class: 'cards-divider', role: 'separator' }, sunkLabel(list.filter(x => S.sunk.has(x.id)), appr)));
    }
    if (heads && part(s) !== lastPart) {
      lastPart = part(s);
      nodes.push(el('div', { class: 'cards-heading', role: 'heading', 'aria-level': '3' }, el('span', { class: 'cards-heading-name' }, s.yeshiva || 'בלי ישיבה'),
        el('span', { class: 'cards-heading-count' }, `${partCount.get(lastPart)}${s.suspended ? ' · מושעים' : ''}`)));
    }
    // הכרטיס כולו, כולל התמונה, הוא כפתור הרישום. התמונה המוגדלת נפתחת בלחיצה ארוכה, יחד עם שאר האפשרויות.
    const card = el('button', { class: 'scard', type: 'button', 'data-id': s.id, disabled: !canEdit },
      el('span', { class: 'stext' }, el('span', { class: 'sname' }, s.name), el('span', { class: 'smeta' }, s.yeshiva ?? ''), el('span', { class: 'sstate' })));
    paint(card, s, appr);
    attachPress(card, () => tap(s), () => openMarkDialog(s));
    // גם כשהרישום סגור (צפייה בלבד) אפשר לפתוח את התמונה בלחיצה ארוכה או ימנית
    const cell = el('div', { class: 'scell', 'data-id': s.id, style: { '--photo': `${size}px` } }, card, avatar(s, { size, className: 'sphoto' }));
    if (!canEdit) cell.addEventListener('contextmenu', e => { e.preventDefault(); openMarkDialog(s); });
    nodes.push(cell);
  }
  host.replaceChildren(...nodes);
  updateCounters(appr);
  updateJump();
}

/**
 * במצב "נרשמו למטה" הנרשמים נמצאים בסוף הרשימה, וברשימה ארוכה (מאות תלמידים) זה רחוק מאוד בגלילה.
 * כפתור צף קופץ ישר אליהם, ומשם חזרה לראש הרשימה.
 */
function updateJump() {
  const reg = document.getElementById('reg');
  if (!reg) return;
  let btn = document.getElementById('reg-jump');
  const divider = reg.querySelector('.cards-divider');
  if (!S.sink || !divider) { btn?.remove(); return; }
  if (!btn) {
    btn = el('button', { type: 'button', class: 'reg-jump', id: 'reg-jump', onclick: () => {
      const d = document.querySelector('#reg .cards-divider');
      if (!d) return;
      const below = d.getBoundingClientRect().top > innerHeight * 0.7;
      const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      if (below) scrollTo({ top: scrollY + d.getBoundingClientRect().top - 130, behavior: smooth }); else scrollTo({ top: 0, behavior: smooth });
    } });
    reg.append(btn);
  }
  const below = divider.getBoundingClientRect().top > innerHeight * 0.7;
  const text = below ? `לנרשמים (${S.sunkVisible ?? 0})` : 'לראש הרשימה';
  if (btn.dataset.text !== text) { btn.dataset.text = text; btn.replaceChildren(icon(below ? 'arrowDown' : 'chevronDown', { size: 16 }), text); btn.classList.toggle('up', !below); }
}
let jumpTick = false;
addEventListener('scroll', () => { if (jumpTick) return; jumpTick = true; requestAnimationFrame(() => { jumpTick = false; if (document.getElementById('reg-jump')) updateJump(); }); }, { passive: true });

/** במצב "נרשמו למטה": הסידור מתעדכן רק כשהרושם עוצר לרגע, כדי שכרטיסים לא יזוזו מתחת לאצבע בזמן רישום רצוף. */
function scheduleSettle() {
  if (!S.sink) return;
  clearTimeout(S.settleTimer);
  S.settleTimer = setTimeout(settle, SETTLE_MS);
}
function settle() {
  const host = document.getElementById('cards');
  if (!host || !S.sink || !S.roster) return;
  if (S.pointerDown || document.querySelector('dialog[open]')) return scheduleSettle();
  const appr = approvedSet(currentSlot());
  const next = new Set(S.roster.students.filter(x => isDone(x.id, appr)).map(x => x.id));
  if (next.size === S.sunk.size && [...next].every(id => S.sunk.has(id))) return;
  const before = new Map([...host.querySelectorAll('.scell')].map(n => [n.dataset.id, n.getBoundingClientRect()]));
  S.sunk = next;
  drawCards();
  S.lockUntil = Date.now() + 350;        // רגע קצר בלי לחיצות, כדי שלחיצה לא תנחת על כרטיס שזז
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const cell of host.querySelectorAll('.scell')) {
    const from = before.get(cell.dataset.id);
    if (!from) continue;
    const to = cell.getBoundingClientRect();
    const dx = from.left - to.left, dy = from.top - to.top;
    if (!dx && !dy) continue;
    if (Math.abs(dy) > innerHeight) continue;                                   // תנועה ארוכה מדי: בלי אנימציה
    cell.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }
}
document.addEventListener('pointerdown', () => { S.pointerDown = true; }, { passive: true });
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { S.pointerDown = false; }, { passive: true });

function paint(card, s, appr = approvedSet(currentSlot())) {
  const m = S.marks.get(s.id);
  const isAppr = !m && appr.has(s.id);
  card.className = `scard ${m?.status ?? ''} ${isAppr ? 'approved' : ''} ${s.suspended ? 'suspended' : ''}`.replace(/\s+/g, ' ').trim();
  card.parentElement?.classList.toggle('done', !!m || isAppr);
  const state = card.querySelector('.sstate');
  // round 22: a late mark on a student with an approval for the seder says so too
  const lateAppr = m?.status === 'late' && appr.has(s.id);
  const label = m ? ([m.status === 'late' && m.lateMinutes != null ? `${m.lateMinutes} דק׳` : '', lateAppr ? 'באישור' : ''].filter(Boolean).join(' · ') || null) : null;
  state.replaceChildren(m ? statusPill(m.status, label) : isAppr ? statusPill('approved') : s.suspended ? statusPill('suspended') : statusPill('unmarked'));
  card.setAttribute('aria-label', `${s.name}. ${m ? (m.status === 'present' ? 'נוכח' : m.status === 'late' ? `איחור${label ? ' ' + label : ''}` : 'חסר') : isAppr ? 'באישור' : 'טרם נרשם'}${s.suspended ? '. מושהה' : ''}`);
}

const markedCount = () => [...S.marks.values()].filter(m => m.status === 'present' || m.status === 'late').length;

/**
 * round 23: the groups this user's own marks (present / late) made on this device are in: still in the queue, sent, or already
 * applied and gone from the queue (kept per user in the device's store, yesterday and today), so a reload without a connection
 * and with an older saved list still lets him sign a seder he marked in.
 */
const mineKey = () => `mineMarked:${ctx.me?.id}`;
const keepMine = () => { const y = new Date(Date.parse(`${todayIso()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10); return k => k.slice(0, 10) >= y; };
async function loadMineLocal() {
  try {
    for (const k of (await kvGet(mineKey())) ?? []) S.mineLocal.add(k);
  } catch { /* no store: the queue and the server's list are enough */ }
  try {
    const groupOf = new Map((S.roster?.students ?? []).map(s => [s.id, s.groupId]));
    for (const e of await allQueued()) {
      if (e.userId !== ctx.me?.id || !['present', 'late'].includes(e.status) || e.state === 'rejected') continue;
      const g = groupOf.get(e.studentId);
      if (g) S.mineLocal.add(`${e.date}|${e.sederId}|${g}`);
    }
  } catch { /* no local queue (yet): what the server knows is enough */ }
  saveMineLocal();
}
function saveMineLocal() {
  const keep = keepMine();
  S.mineLocal = new Set([...S.mineLocal].filter(keep));
  kvSet(mineKey(), [...S.mineLocal]).catch(() => {});
}
/** round 23: the groups of this seder the user himself marked in, from any device (the server) and on this one (src/declaration-rule.mjs) */
function myGroups(slot = currentSlot()) {
  const prefix = `${slot.date}|${slot.sederId}|`;
  return new Set([...(S.roster?.myMarked ?? []), ...S.mineLocal].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)));
}
/**
 * קבוצות הרישום שאפשר להצהיר עליהן מהמכשיר הזה (מי שברשימה), עם כמה נוכחים נרשמו בכל אחת והסף שלה.
 * round 23: only the groups the user himself marked in, in this seder: nobody is asked to sign for a seder he did not mark in.
 */
function declarationGroups() {
  const thresholds = S.roster.declaration?.thresholds ?? {};
  const req = S.roster.declaration?.required ?? null;
  const own = myGroups();
  return S.roster.groups.filter(g => own.has(g.id) && S.roster.students.some(s => s.groupId === g.id) && (!req || req[g.id] !== false || S.roster.declaration?.mode === 'optional')).map(g => ({ id: g.id, name: g.name,
    marked: S.roster.students.filter(s => s.groupId === g.id && ['present', 'late'].includes(S.marks.get(s.id)?.status)).length,
    threshold: thresholds[g.id] ?? S.roster.declaration?.threshold ?? null }));
}

/** מצב הכפתור "סיימתי לרשום": זמין מהרגע שהרישום הגיע לסף, ומציג את שם הרושם אחרי החתימה */
function updateDone() {
  const config = S.roster?.declaration;
  if (!S.doneCtl || !config) return;
  const slot = currentSlot();
  const here = d => d.sederId === slot.sederId && d.date === slot.date;
  const mine = [...(S.roster.declarations ?? []).filter(d => here(d) && d.userId === ctx.me?.id), ...S.signedLocal.filter(here)].at(-1) ?? null;
  // אפשר להצהיר כשלפחות קבוצה אחת שהמשתמש רשם בה הגיעה לסף שלה (round 23: a seder he did not mark in asks nothing of him)
  const groups = declarationGroups();
  const ready = groups.filter(g => !g.threshold || g.marked >= g.threshold);
  const marked = markedCount();
  const noGroups = !S.roster.groups?.length;       // a roster without registration groups: as before
  const canSign = noGroups ? (!config.threshold || marked >= config.threshold) : ready.length > 0;
  const near = [...groups].sort((a, b) => b.marked - a.marked)[0];
  S.doneCtl.set({ signedBy: mine?.registrar ?? null, canSign, threshold: near?.threshold ?? config.threshold, marked: near?.marked ?? marked, own: noGroups || groups.length > 0 });
  const note = document.getElementById('sign-note');
  if (note) note.hidden = !((config.mode === 'required' || Object.values(config.required ?? {}).some(Boolean)) && canSign && !mine);
}

function updateCounters(appr = approvedSet(currentSlot())) {
  updateDone();
  const host = document.getElementById('counters');
  if (!host) return;
  const scope = S.roster.students.filter(s => !s.suspended && (S.group === 'all' || s.groupId === S.group));
  const st = id => S.marks.get(id)?.status;
  const present = scope.filter(s => st(s.id) === 'present' || st(s.id) === 'late').length;
  const late = scope.filter(s => st(s.id) === 'late').length;
  const approved = scope.filter(s => !S.marks.has(s.id) && appr.has(s.id)).length;
  const remaining = scope.filter(s => !S.marks.has(s.id) && !appr.has(s.id)).length;
  const c = (value, label, warn) => el('div', { class: `counter${warn ? ' warn' : ''}` }, el('strong', {}, value), el('span', {}, label));
  // שני המונים הראשיים הם גם כפתורים: לחיצה מציגה רק את הקבוצה הזו (גם כשהחלק העליון מקופל), ולחיצה נוספת מחזירה לכולם
  const f = (value, label, warn, show, hint) => el('button', { type: 'button', class: `counter counter-btn${warn ? ' warn' : ''}`, 'aria-pressed': String(S.show === show), title: hint,
    onclick: () => { S.show = S.show === show ? 'all' : show; draw(); } }, el('strong', {}, value), el('span', {}, label));
  // (replaceChildren would print a null as text, so the optional counter is filtered out)
  host.replaceChildren(...[f(`${present}/${scope.length}`, 'נרשמו', false, 'marked', 'הצגת מי שכבר נרשם בלבד. לחיצה נוספת: כולם'), c(String(late), 'איחורים'), seesApprovals() ? c(String(approved), 'באישור') : null,
    f(String(remaining), 'טרם נרשמו', remaining > 0, 'unmarked', 'הצגת מי שטרם נרשם בלבד. לחיצה נוספת: כולם')].filter(Boolean));
}

function updateMeta() {
  const host = document.getElementById('seder-meta');
  if (!host || !S.roster) return;
  const slot = currentSlot();
  // הרישום נפתח או נסגר מאז שהמסך צויר (למשל "ייפתח ב־15:30" כשהשעה כבר 15:30): מציירים מחדש, בלי לחכות לרענון
  if (S.drawnEditable && S.drawnEditable !== `${slot.date}|${slot.sederId}|${editable(slot)}` && !document.querySelector('dialog[open]')) { draw(); return; }
  const now = Date.now();
  const close = closesAt(slot);
  const left = Math.ceil((close - now) / 60_000);
  const parts = [el('span', {}, icon('clock', { size: 16 }), `${timeHM(slot.startsAt)}–${timeHM(slot.endsAt)}`)];
  if (slot.date !== rosterToday()) parts.push(el('span', {}, icon('calendar', { size: 16 }), hebrewDate(slot.date, { weekday: true })));
  else if (now < Date.parse(slot.startsAt)) parts.push(el('span', {}, `הרישום ייפתח ב־${timeHM(slot.startsAt)}`));
  else if (now <= close) parts.push(el('span', {}, `הרישום פתוח עוד ${left} דק׳`));
  else parts.push(el('span', {}, 'הרישום נסגר'));
  // זמן האיחור לפי הקבוצות שבתצוגה: אם כולן באותו זמן מציגים אותו, אחרת "לפי הקבוצה"
  const inView = S.group && S.group !== 'all' ? [S.group] : [...new Set(S.roster.students.map(s => s.groupId))];
  const lates = [...new Set(inView.map(g => lateMinutesFor(slot, g)))];
  parts.push(el('span', {}, lates.length > 1 ? 'זמן האיחור לפי הקבוצה' : lates[0] < 0 ? 'בלי איחור אוטומטי' : `מ־${timeHM(new Date(lateAt(slot, inView[0])).toISOString())} נרשם כאיחור`));
  host.replaceChildren(...parts);
}

function setSize(delta) {
  S.size = Math.min(5, Math.max(0, S.size + delta));
  savePref('regSize', S.size);
  document.getElementById('cards')?.setAttribute('class', `cards size-${S.size}`);
  drawCards();
}

// ===== לחיצות =====
function attachPress(node, onTap, onMenu) {
  let timer = null;
  let long = false;
  node.addEventListener('pointerdown', e => {
    if (e.button !== 0 || node.disabled) return;
    long = false;
    timer = setTimeout(() => { long = true; navigator.vibrate?.(15); onMenu(); }, LONG_PRESS_MS);
  });
  const cancel = () => { clearTimeout(timer); timer = null; };
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(ev, cancel);
  node.addEventListener('contextmenu', e => {
    e.preventDefault();
    cancel();
    if (!long && !node.disabled) onMenu();
    long = true;
    setTimeout(() => { long = false; }, 400); // לחיצה שתבוא אחר כך (מקלדת או לחיצה רגילה) לא תיבלע
  });
  node.addEventListener('click', e => {
    if (long && e.detail !== 0) { e.preventDefault(); long = false; return; } // detail=0: הפעלה מהמקלדת
    long = false;
    onTap();
  });
  node.addEventListener('keydown', e => {
    if ((e.key === 'Enter' && e.shiftKey) || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); onMenu(); }
  });
}

/** סטטוס ברירת המחדל ללחיצה: נוכח, או איחור אם עבר זמן האיחור (רק בסדר של היום). */
function autoStatus(slot, student) {
  const at = nowMs(); // קריאת זמן אחת לסטטוס ולדקות
  // איחור אוטומטי רק בזמן הסדר עצמו. אחרי שהסדר הסתיים אי אפשר לדעת מתי התלמיד הגיע, ולכן לחיצה רושמת "נוכח";
  // מי שרוצה לרשום איחור בדיעבד עושה זאת בחלונית (לחיצה ארוכה), עם מספר הדקות.
  if (slot.date === rosterToday() && at > lateAt(slot, student?.groupId) && at <= Date.parse(slot.endsAt)) return { status: 'late', lateMinutes: minutesSinceStart(slot, at) };
  return { status: 'present', lateMinutes: null }; // רישום בדיעבד לסדר מיום קודם: נוכח; לאיחור משתמשים בחלונית
}

function tap(s) {
  const slot = currentSlot();
  if (!editable(slot) || Date.now() < S.lockUntil) return;
  if (S.marks.has(s.id)) {
    if (Date.now() - S.hintShownAt > 4000) { S.hintShownAt = Date.now(); toast(`${s.name} כבר נרשם. לשינוי: לחיצה ארוכה.`, { duration: 3000 }); }
    return;
  }
  // round 15: a student with an approval who is here is marked like anyone else (present beats the approval; the approval stays for other sedarim)
  const next = autoStatus(slot, s);
  save(s, next.status, next.lateMinutes);
}

const isCurrent = slot => S.slotKey === `${slot.date}|${slot.sederId}`;

async function save(s, status, lateMinutes = null, { slot = currentSlot() } = {}) {
  const previous = isCurrent(slot) ? S.marks.get(s.id) ?? null : (await localMarksFor(slot.date, slot.sederId)).get(s.id) ?? null;
  const mine = status === 'clear' ? null : { status, lateMinutes: status === 'late' ? lateMinutes : null, at: new Date(nowMs()).toISOString() };
  const repaint = () => {
    if (!isCurrent(slot)) return;
    const card = document.querySelector(`.scard[data-id="${CSS.escape(s.id)}"]`);
    if (card) paint(card, s);
    updateCounters();
  };
  if ((status === 'present' || status === 'late') && s.groupId && !S.mineLocal.has(`${slot.date}|${slot.sederId}|${s.groupId}`)) { S.mineLocal.add(`${slot.date}|${slot.sederId}|${s.groupId}`); saveMineLocal(); }
  if (isCurrent(slot)) { if (mine) S.marks.set(s.id, mine); else S.marks.delete(s.id); repaint(); }
  try {
    await recordMark({ userId: ctx.me.id, sessionId: ctx.me.sessionId, studentId: s.id, sederId: slot.sederId, date: slot.date, status, lateMinutes });
  } catch (err) {
    // הרישום לא נשמר במכשיר: מחזירים את המצב הקודם, רק אם בינתיים לא נרשם משהו חדש יותר לאותו תלמיד
    if (isCurrent(slot) && S.marks.get(s.id) === mine) { if (previous) S.marks.set(s.id, previous); else S.marks.delete(s.id); repaint(); }
    toast(`הרישום של ${s.name} לא נשמר: ${err.message}`, { kind: 'error' });
    return false;
  }
  navigator.serviceWorker?.ready.then(reg => reg.sync?.register('marks')).catch(() => {});
  ctx.refreshConn(); ctx.trySync?.(40);
  // בלי הודעה קופצת: הכרטיס עצמו מראה את הרישום. הודעה מופיעה רק כשמשהו לא הצליח.
  scheduleSettle();
  return true;
}

// ===== חלונית רישום =====
function openMarkDialog(s) {
  const slot = currentSlot();
  const canEdit = editable(slot);
  const current = S.marks.get(s.id);
  const appr = approvedSet(slot).has(s.id);
  const suggested = current?.status === 'late' ? current.lateMinutes ?? minutesSinceStart(slot) : Math.max(1, minutesSinceStart(slot));
  const minutes = input({ type: 'number', inputmode: 'numeric', min: 0, max: 600, value: String(suggested), 'aria-label': 'דקות איחור' });
  const lateRow = el('div', { class: 'minutes', hidden: current?.status !== 'late' },
    el('label', { for: minutes.id || (minutes.id = 'late-min') }, 'דקות איחור:'),
    button('', () => { minutes.value = String(Math.max(0, Number(minutes.value || 0) - 5)); }, { iconName: 'minus', ariaLabel: 'פחות 5 דקות', size: 'sm' }),
    minutes,
    button('', () => { minutes.value = String(Math.min(600, Number(minutes.value || 0) + 5)); }, { iconName: 'plus', ariaLabel: 'עוד 5 דקות', size: 'sm' }),
    button('שמירת איחור', () => { const m = Number(minutes.value); if (!Number.isInteger(m) || m < 0 || m > 600) { toast('מספר דקות לא תקין', { kind: 'error' }); return; } d.close(); save(s, 'late', m); }, { variant: 'primary' }));
  const choice = (status, label, iconName) => el('button', { type: 'button', class: `choice ${status}`, 'aria-pressed': String(current?.status === status),
    onclick: () => { if (status === 'late') { lateRow.hidden = false; minutes.focus(); minutes.select(); return; } d.close(); save(s, status); } }, icon(iconName, { size: 26 }), label);
  // התמונה המוגדלת: הקטנה (שכבר שמורה במכשיר) מוצגת מיד, והגדולה מחליפה אותה כשהיא מגיעה
  let photo = null;
  if (photoUrl(s)) {
    photo = el('img', { class: 'mark-photo', src: photoUrl(s, 'thumb'), alt: `התמונה של ${s.fullName ?? s.name}` });
    const full = new Image();
    full.onload = () => { photo.src = full.src; };
    full.src = photoUrl(s, 'full');
  }
  const body = el('div', { class: 'mark-dialog' },
    photo ? el('div', { class: 'mark-photo-wrap' }, photo) : null,
    el('div', { class: 'mark-dialog-main' },
      el('div', {}, el('strong', { style: { fontSize: '1.15rem' } }, s.fullName ?? s.name), el('div', { class: 'muted' }, [s.group, s.yeshiva].filter(Boolean).join(' · ')),
        el('div', { style: { marginTop: '4px' } }, current ? statusPill(current.status, current.status === 'late' && current.lateMinutes != null ? `${current.lateMinutes} דק׳` : `נרשם ב־${timeHM(current.at)}`) : appr ? statusPill('approved') : statusPill('unmarked'))),
      canEdit ? el('div', { class: 'status-choices' }, choice('present', 'נוכח', 'check'), choice('late', 'איחור', 'clock'), choice('absent', 'חסר', 'x')) : el('p', { class: 'muted', style: { margin: 0 } }, 'הרישום לסדר הזה סגור. אפשר לצפות בלבד.'),
      canEdit ? lateRow : null));
  const actions = canEdit ? [
    current ? button('ניקוי רישום', () => { d.close(); save(s, 'clear'); }, { variant: 'quiet', iconName: 'undo' }) : null,
    ctx.can('approvals.create') ? button('אישור…', () => approvalForm(d, s, slot), { variant: 'secondary', iconName: 'file' }) : null,
  ].filter(Boolean) : [];
  const d = dialog({ title: canEdit ? 'רישום' : s.name, body, actions, size: photo ? 'md' : 'sm' });
}

/** אישור מתוך מסך הרישום: אותו טופס כמו בכל המערכת, כך שאפשר להוסיף גם תלמידים נוספים. */
async function approvalForm(d, s, slot) {
  if (!navigator.onLine) { toast('יצירת אישור דורשת חיבור לאינטרנט.', { kind: 'error' }); return; }
  d.close();
  const sedarim = [...new Map(S.roster.slots.map(x => [x.sederId, x])).values()].sort((a, b) => a.order - b.order).map(x => ({ id: x.sederId, name: x.name }));
  const { openApprovalForm } = await import('./screens/approvals.mjs');
  openApprovalForm({ preselected: [s.id], students: S.roster.students.map(x => ({ ...x, status: 'active' })), sedarim,
    start: { date: slot.date, sederId: slot.sederId }, end: { date: slot.date, sederId: sedarim.at(-1)?.id }, onSaved: () => refresh() });
}

async function markRestAbsent() {
  const slot = currentSlot();
  const appr = approvedSet(slot);
  const rest = S.roster.students.filter(s => (!s.onlyOn || s.onlyOn === slot.date) && !s.suspended && (S.group === 'all' || s.groupId === S.group) && !S.marks.has(s.id) && !appr.has(s.id));
  if (!rest.length) { toast('כל התלמידים כבר נרשמו.'); return; }
  const groupName = S.group === 'all' ? '' : ` בקבוצה "${S.roster.groups.find(g => g.id === S.group)?.name}"`;
  const confirmed = await confirmDialog({ title: 'סימון הנותרים כחסרים', message: `${rest.length} תלמידים${groupName} שטרם נרשמו יסומנו כחסרים ב${slot.name}.${seesApprovals() ? ' תלמידים באישור לא יסומנו.' : ''} אפשר לתקן כל אחד אחר כך בלחיצה ארוכה.`, confirmLabel: `סמן ${rest.length} כחסרים`, danger: true });
  if (!confirmed) return;
  let ok = 0;
  let failed = 0;
  for (const s of rest) {
    if (S.marks.has(s.id)) continue; // נרשם בינתיים
    if (await save(s, 'absent', null, { slot })) ok++; else failed++;
  }
  drawCards();
  toast(failed ? `${ok} סומנו כחסרים. ${failed} לא נשמרו – נסה שוב.` : `${ok} תלמידים סומנו כחסרים`, { kind: failed ? 'error' : 'ok' });
}
