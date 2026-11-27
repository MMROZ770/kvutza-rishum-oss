// תזכורות ומשימות מכל מקום במערכת: כפתור אחד (remindButton) שכל מסך מוסיף בשורה אחת, וחלונית אחת לקביעה ולעריכה.
// תזכורת יכולה להיות קשורה לתלמיד, למייל, לשיחת סמס או וואטסאפ, לאישור או לקישור, או לשום דבר ("תזכורת חופשית").
// הפעמון בסרגל העליון מציג מה שהגיע זמנו. הכל נשמר בשרת (src/reminders.mjs) ומופיע גם ביומן (/calendar).
import { el, api, load, icon, button, field, input, textarea, select, dialog, toast, confirmDialog, hebrewDatePicker, hebrewDate, todayIso, addDays, weekdayIndex, loadPref, savePref, emptyState } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { go } from './nav.mjs';
import { nameMatches } from './names.mjs';
import { matchName } from './name-match.mjs';

const TZ = 'America/New_York';
export const CHANNEL_LABEL = { email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ' };
export const KIND_LABEL = { reminder: 'תזכורת', task: 'משימה', notice: 'הודעה' };
export const STATUS_LABEL = { open: 'פתוחה', doing: 'בטיפול', done: 'בוצעה', cancelled: 'בוטלה' };
const REPEAT = [['', 'לא חוזרת'], ['daily', 'כל יום'], ['weekly', 'כל שבוע'], ['monthly', 'כל חודש']];

/** שעון ניו יורק: רגע מתאריך ושעה מקומיים, והפוך */
export function nyInstant(day, hm = '09:00') {
  const guess = new Date(`${day}T${hm}:00Z`);
  const off = d => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
    return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(d.getTime() / 60000) * 60000) / 60000; };
  const first = new Date(guess.getTime() - off(guess) * 60000);
  const second = off(first);
  return second === off(guess) ? first : new Date(guess.getTime() - second * 60000);
}
export const nyDay = at => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(at));
export const nyTime = at => new Date(at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ });
/** "יום ג׳, ז׳ כסלו, 09:00" */
export function whenLabel(item) {
  if (!item.dueAt) return 'בלי מועד';
  const day = nyDay(item.dueAt);
  const rel = day === todayIso() ? 'היום' : day === addDays(todayIso(), 1) ? 'מחר' : day === addDays(todayIso(), -1) ? 'אתמול' : hebrewDate(day, { style: 'short' });
  return item.allDay ? rel : `${rel}, ${nyTime(item.dueAt)}`;
}

/** תווית קצרה ללמה התזכורת קשורה */
export function contextLabel(c, item = {}) {
  if (!c || c.type === 'free') return item.studentName ? `תלמיד: ${item.studentName}` : null;
  const name = c.label ?? item.studentName;
  return { student: `תלמיד: ${name ?? ''}`, mail: `מייל: ${c.subject ?? c.label ?? ''}`, sms: `שיחת סמס: ${c.label ?? ''}`, wa: `וואטסאפ: ${c.label ?? ''}`, approval: `אישור: ${c.label ?? ''}`,
    link: c.label ?? 'קישור', rule: 'התראה קבועה', task: 'משימה' }[c.type] ?? null;
}
const contextIcon = c => ({ student: 'user', mail: 'mail', sms: 'message', wa: 'chat', approval: 'file', link: 'link', rule: 'filter' })[c?.type] ?? 'bell';

/** כותרת מוצעת לפי ההקשר (אפשר לשנות) */
function suggestedTitle(c) {
  if (!c) return '';
  if (c.type === 'student') return `לחזור ל${c.label ?? 'תלמיד'}`;
  if (c.type === 'mail') return c.subject ? `לחזור למייל: ${c.subject}` : 'לחזור למייל';
  if (c.type === 'sms' || c.type === 'wa') return `לחזור לשיחה עם ${c.label ?? 'איש הקשר'}`;
  if (c.type === 'approval') return `לבדוק את האישור${c.label ? ` של ${c.label}` : ''}`;
  return c.label ?? '';
}

let staffPromise = null;
const staffList = () => (staffPromise ??= api('GET', '/api/reminders/staff').catch(error => { staffPromise = null; throw error; }));

/** בחירת תלמיד קטנה (לקישור תזכורת חופשית לתלמיד) */
function studentField(initial, onPick) {
  const box = input({ type: 'search', placeholder: 'חיפוש תלמיד לקישור (לא חובה)', 'aria-label': 'קישור לתלמיד', autocomplete: 'off', value: initial?.name ?? '' });
  const results = el('div', { class: 'rm-results', role: 'listbox', hidden: true });
  let all = null;
  box.addEventListener('input', async () => {
    const q = box.value.trim();
    if (!q) { results.hidden = true; onPick(null); return; }
    all ??= (await load('/api/students').catch(() => ({ students: [] }))).students;
    const byId = new Map(all.map(s => [s.id, s]));
    const hits = ctx.feature?.('smart_autocomplete') !== false ? matchName(q, all, { limit: 6 }).map(m => byId.get(m.studentId)).filter(Boolean) : all.filter(s => nameMatches(s.name, q)).slice(0, 6);
    results.hidden = !hits.length;
    results.replaceChildren(...hits.map(s => el('button', { type: 'button', class: 'menu-item', role: 'option', onclick: () => { box.value = s.name; results.hidden = true; onPick({ id: s.id, name: s.name }); } }, s.name, el('small', { class: 'muted' }, s.group ?? ''))));
  });
  return el('div', { class: 'rm-student' }, box, results);
}

/**
 * חלונית קביעה או עריכה של תזכורת או משימה.
 * @param {object} [context] { type: free|student|mail|sms|wa|approval|link, label, studentId, ... }
 * @param {{ kind?: 'reminder'|'task', item?: object, date?: string, onSaved?: Function }} [opts]
 */
export async function openReminderDialog(context = null, { kind = 'reminder', item = null, date = null, onSaved = null } = {}) {
  const editing = !!item;
  const c = item?.context ?? context ?? { type: 'free' };
  let mode = item?.kind === 'task' ? 'task' : item ? 'reminder' : kind;
  let me = { email: null, phone: null };

  const title = input({ maxlength: 200, value: item?.title ?? suggestedTitle(c), placeholder: 'על מה להזכיר? למשל: להתקשר להורים', 'aria-label': 'על מה' });
  const note = textarea({ rows: 2, maxlength: 1000, value: item?.note ?? '', placeholder: 'הערה שתופיע בתזכורת (לא חובה)' });

  // ===== מתי =====
  const now = new Date();
  const nyNowDay = todayIso();
  const hour = Number(nyTime(now).slice(0, 2));
  const toSunday = (7 - weekdayIndex(nyNowDay)) % 7 || 7;
  const quick = [['hour', 'בעוד שעה', () => new Date(Date.now() + 3_600_000)], ...(hour < 19 ? [['evening', 'הערב ב־20:00', () => nyInstant(nyNowDay, '20:00')]] : []),
    ['tomorrow', 'מחר ב־9:00', () => nyInstant(addDays(nyNowDay, 1), '09:00')], ['sunday', 'ביום ראשון ב־9:00', () => nyInstant(addDays(nyNowDay, toSunday), '09:00')],
    ['week', 'בעוד שבוע', () => nyInstant(addDays(nyNowDay, 7), '09:00')], ['custom', 'מועד אחר…', null], ['none', 'בלי מועד', null]];
  let pick = item ? (item.dueAt ? 'custom' : 'none') : date ? 'custom' : mode === 'task' ? 'none' : 'tomorrow';
  const startDay = item?.dueAt ? nyDay(item.dueAt) : date ?? addDays(nyNowDay, 1);
  const day = hebrewDatePicker({ label: 'תאריך', value: startDay, min: editing ? undefined : nyNowDay });
  const time = input({ type: 'time', value: item?.dueAt && !item.allDay ? nyTime(item.dueAt) : '09:00', 'aria-label': 'שעה' });
  const allDay = el('input', { type: 'checkbox', checked: !!item?.allDay });
  const allDayLabel = el('label', { class: 'check' }, allDay, 'בלי שעה (כל היום)');
  // יום בלי שעה: המייל והוואטסאפ יוצאים בשעת ברירת המחדל (08:00 שעון ניו יורק). אפשר לשנות כאן, וזה נשמר בהעדפות האישיות.
  let remindTime = loadPref('remindTime', '08:00');
  const sendTime = el('p', { class: 'remind-sendtime', 'aria-live': 'polite' });
  const hm = v => String(v ?? '').replace(/^0(\d)/, '$1');
  function drawSendTime() {
    const noTime = pick === 'custom' && (allDay.checked || !time.value);
    sendTime.hidden = !(noTime || pick === 'none');
    if (sendTime.hidden) return;
    if (pick === 'none') {
      sendTime.replaceChildren(icon('info', { size: 14 }), forOther() ? 'בלי מועד: ההודעה למי שהמשימה הוטלה עליו נשלחת עכשיו, ואחר כך המשימה ביומן ובלוח הבקרה.' : 'בלי מועד: המשימה ביומן ובלוח הבקרה, ולא נשלחת במייל, בסמס או בוואטסאפ.');
      return;
    }
    const past = day.value === nyNowDay && nyInstant(day.value, remindTime) <= new Date();
    const edit = input({ type: 'time', value: remindTime, 'aria-label': 'שעת השליחה ליום בלי שעה', style: { width: '110px' }, hidden: true,
      onchange: e => { if (!e.target.value) return; remindTime = e.target.value; savePref('remindTime', remindTime); drawSendTime(); } });
    sendTime.replaceChildren(icon('clock', { size: 14 }), past ? el('span', {}, el('strong', {}, 'יישלח מיד'), ` (השעה ${hm(remindTime)} כבר עברה היום)`) : el('span', {}, 'יישלח ב־', el('strong', {}, hm(remindTime)), ' (שעון ניו יורק)'),
      el('button', { type: 'button', class: 'link-btn', title: 'שעת השליחה לתזכורת בלי שעה. נשמרת בהגדרות האישיות שלך.', onclick: e => { e.currentTarget.hidden = true; edit.hidden = false; edit.focus(); } }, 'שינוי'), edit);
  }
  allDay.addEventListener('change', () => { time.disabled = allDay.checked; drawSendTime(); });
  time.addEventListener('input', drawSendTime);
  time.disabled = allDay.checked;
  const custom = el('div', { class: 'form-grid rm-custom' }, field('תאריך', day), field('שעה', time), allDayLabel);
  const when = el('div', { class: 'chips', role: 'group', 'aria-label': 'מתי להזכיר' });
  const drawWhen = () => {
    if (mode === 'reminder' && pick === 'none') pick = 'tomorrow';
    when.replaceChildren(...quick.filter(([k]) => k !== 'none' || mode === 'task').map(([key, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(key === pick),
      onclick: () => { pick = key; drawWhen(); } }, label)));
    custom.hidden = pick !== 'custom';
    drawSendTime();
  };
  day.addEventListener('change', () => drawSendTime());

  // ===== למי (משימה) =====
  const assignee = select([[ctx.me.id, `${ctx.me.name} (אני)`]], { 'aria-label': 'למי המשימה' });
  const status = select(Object.entries(STATUS_LABEL).filter(([k]) => k !== 'cancelled'), { value: item?.status ?? 'open', 'aria-label': 'מצב' });
  staffList().then(r => {
    me = { email: r.myEmail, phone: r.myPhone }; fillAddr();
    if (r.remindTime && !loadPref('remindTime', null)) { remindTime = r.remindTime; drawSendTime(); }
    assignee.replaceChildren(...r.staff.filter(u => !ctx.me.readOnly || u.id === ctx.me.id).map(u => el('option', { value: u.id }, u.id === ctx.me.id ? `${u.name} (אני)` : u.name)));
    assignee.value = item?.kind === 'task' ? item.userId : ctx.me.id;
    drawHow();
  }).catch(() => {});
  if (item?.kind === 'task') assignee.value = item.userId;
  assignee.addEventListener('change', () => { drawHow(); drawSendTime(); });
  const taskBox = el('div', { class: 'form-grid' }, field('למי', assignee), editing ? field('מצב', status) : null);

  // ===== איך =====
  const chans = new Set(item ? item.channels : loadPref('remindChannels', []));
  const addr = {
    email: input({ type: 'text', dir: 'ltr', placeholder: 'name@example.com', 'aria-label': 'כתובות מייל לתזכורת' }),
    sms: input({ type: 'text', dir: 'ltr', placeholder: '+1-929-555-0123', 'aria-label': 'מספרים לסמס' }),
    whatsapp: input({ type: 'text', dir: 'ltr', placeholder: '+1-929-555-0123', 'aria-label': 'מספרים לוואטסאפ' }),
  };
  const touched = new Set();
  for (const [k, box] of Object.entries(addr)) box.addEventListener('input', () => touched.add(k));
  function fillAddr() {
    for (const k of Object.keys(addr)) {
      if (touched.has(k)) continue;
      const mine = item?.targets?.[k]?.join(', ') ?? (k === 'email' ? me.email : me.phone) ?? '';
      addr[k].value = mine;
    }
  }
  const forOther = () => mode === 'task' && assignee.value && assignee.value !== ctx.me.id;
  const howRows = el('div', { style: { display: 'grid', gap: '8px' } });
  const how = el('div', { class: 'chips', role: 'group', 'aria-label': 'איך להזכיר (אפשר כמה)' });
  function drawHow() {
    how.replaceChildren(el('span', { class: 'chip', 'aria-pressed': 'true', title: 'תמיד: בפעמון למעלה, ביומן ובלוח הבקרה' }, 'במערכת'),
      ...Object.entries(CHANNEL_LABEL).map(([key, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(chans.has(key)),
        onclick: () => { if (chans.has(key)) chans.delete(key); else chans.add(key); savePref('remindChannels', [...chans]); drawHow(); } }, label)));
    const other = forOther();
    const who = other ? assignee.selectedOptions[0]?.textContent : null;
    howRows.replaceChildren(...(other ? (chans.size ? [el('p', { class: 'field-hint', style: { margin: 0 } }, `יישלח לכתובות של ${who} כפי שמוגדרות במערכת.`)] : [])
      : Object.keys(CHANNEL_LABEL).filter(k => chans.has(k)).map(k => field(`${CHANNEL_LABEL[k]} אל`, addr[k], { hint: 'אפשר כמה, מופרדים בפסיק' }))));
  }
  fillAddr();

  // "מה לצרף" שייך רק לתזכורת על הודעה (מייל, סמס, וואטסאפ): כל ההודעה, או רק הכותרת וקישור אליה. בשאר התזכורות אין מה לבחור.
  const aboutMessage = ['mail', 'sms', 'wa'].includes(c.type);
  let content = aboutMessage ? item?.content ?? loadPref('remindContent', 'full') : 'full';
  const what = el('div', { class: 'segmented', role: 'group', 'aria-label': 'מה לצרף' }, [['full', c.type === 'mail' ? 'כל המייל' : 'כל השיחה'], ['brief', 'רק הכותרת וקישור']].map(([k, label]) =>
    el('button', { type: 'button', 'aria-pressed': String(content === k), onclick: e => { content = k; savePref('remindContent', k); for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); } }, label)));
  const aiBox = el('input', { type: 'checkbox', checked: item ? !!item.aiSummary : !!loadPref('remindAi', false), onchange: e => savePref('remindAi', e.target.checked) });
  const repeat = select(REPEAT, { value: item?.repeat ?? '', 'aria-label': 'חזרה' });
  let student = item?.studentId ? { id: item.studentId, name: item.studentName } : c.type === 'student' ? { id: c.studentId, name: c.label } : null;
  const studentBox = c.type === 'student' ? null : studentField(student, s => { student = s; });

  const kindSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סוג' });
  const drawKind = () => {
    kindSeg.replaceChildren(...[['reminder', 'תזכורת לעצמי'], ['task', 'משימה']].map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(mode === k), disabled: editing && item.kind !== k,
      onclick: () => { mode = k; drawKind(); drawWhen(); drawHow(); taskBox.hidden = mode !== 'task'; } }, label)));
    taskBox.hidden = mode !== 'task';
  };
  drawKind(); drawWhen(); drawHow();

  const label = contextLabel(c, item ?? {});
  const more = el('details', { class: 'rm-more', open: !!(item?.repeat || (item && aboutMessage && item.content === 'brief') || item?.aiSummary) },
    el('summary', {}, aboutMessage ? 'אפשרויות נוספות: חזרה, מה לצרף, סיכום AI, קישור לתלמיד' : 'אפשרויות נוספות: חזרה, סיכום AI, קישור לתלמיד'),
    el('div', { style: { display: 'grid', gap: '12px', marginTop: '10px' } },
      field('חזרה', repeat),
      aboutMessage ? el('div', { class: 'field' }, el('span', { class: 'field-label' }, c.type === 'mail' ? 'מה לצרף מהמייל' : 'מה לצרף מהשיחה'), what) : null,
      el('label', { class: 'check' }, aiBox, 'לצרף סיכום קצר של ה־AI (כשיש תוכן: מייל, שיחה, מצב התלמיד)'),
      studentBox ? field('קישור לתלמיד', studentBox) : null));
  const err = el('p', { class: 'field-error', role: 'alert' });

  const d = dialog({ title: editing ? (item.kind === 'task' ? 'עריכת משימה' : 'עריכת תזכורת') : 'תזכורת או משימה', size: 'md', body: el('div', { class: 'rm-form' },
    label ? el('p', { class: 'rm-about' }, icon(contextIcon(c), { size: 16 }), label) : null,
    editing ? null : kindSeg,
    field('על מה', title, { required: true }),
    taskBox,
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי'), when, custom, sendTime),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'איך'), how, howRows,
      c.type === 'mail' ? el('p', { class: 'field-hint', style: { margin: 0 } }, 'בזמן שנקבע המייל חוזר ל"לא נקראו" ומופיע בראש מסך המייל.') : null),
    field('הערה', note),
    more, err),
  actions: [
    button(editing ? 'שמירה' : 'קביעה', async () => {
      err.textContent = '';
      let dueAt = null, dueDate = null, isAllDay = false;
      if (pick === 'custom') {
        // בלי שעה (או שדה השעה ריק): השרת קובע את שעת השליחה לפי ההעדפה (08:00 כברירת מחדל)
        if (allDay.checked || !time.value) { dueDate = day.value; isAllDay = true; }
        else dueAt = nyInstant(day.value, time.value).toISOString();
      } else if (pick !== 'none') dueAt = quick.find(q => q[0] === pick)[2]().toISOString();
      if (mode === 'reminder' && !dueAt && !dueDate) { err.textContent = 'צריך לבחור מתי להזכיר.'; return; }
      if (dueDate && dueDate < nyNowDay) { err.textContent = 'התאריך כבר עבר.'; return; }
      if (dueAt && !editing && new Date(dueAt) <= new Date()) { err.textContent = 'המועד כבר עבר. צריך לבחור מועד עתידי.'; return; }
      const body = { id: item?.id, kind: mode, title: title.value, note: note.value, channels: [...chans], content, aiSummary: aiBox.checked, repeat: repeat.value || null,
        dueAt: dueAt ?? (dueDate ? undefined : null), dueDate: dueDate ?? undefined, allDay: isAllDay, context: c.type === 'free' && student ? { type: 'student', studentId: student.id, label: student.name } : c,
        studentId: student?.id ?? null };
      if (mode === 'task') { body.assignee = assignee.value; if (editing) body.status = status.value; }
      if (!forOther()) body.targets = Object.fromEntries([...chans].map(k => [k, addr[k].value.split(/[,;\s]+/).filter(Boolean)]));
      try {
        const r = await api('POST', '/api/reminders', body);
        d.close();
        toast(mode === 'task' ? (forOther() ? `המשימה נשלחה אל ${assignee.selectedOptions[0]?.textContent ?? ''}` : 'המשימה נשמרה') : dueAt ? `תזכורת נקבעה: ${whenLabel({ dueAt })}` : `תזכורת נקבעה: ${whenLabel({ dueAt: nyInstant(dueDate, remindTime).toISOString(), allDay: true })}, תישלח ב־${hm(remindTime)}`);
        refreshBell();
        onSaved?.(r);
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'bell' }),
    editing && item.canEdit ? button(item.kind === 'task' ? 'ביטול המשימה' : 'ביטול התזכורת', async () => {
      if (!(await confirmDialog({ title: 'ביטול', message: `לבטל את "${item.title}"?`, confirmLabel: 'ביטול', cancelLabel: 'חזרה', danger: true }))) return;
      try { await api('POST', '/api/reminders/cancel', { id: item.id }); d.close(); toast('בוטל'); refreshBell(); onSaved?.(); } catch (e) { err.textContent = e.message; }
    }, { variant: 'quiet' }) : null,
    button('סגירה', () => d.close(), { variant: 'quiet' }),
  ].filter(Boolean) });
  title.focus();
  title.select?.();
  return d;
}

/**
 * כפתור "תזכורת" לכל מסך. context: על מה (תלמיד, שיחה, מייל, אישור...). opts: size, label, variant, compact (סמל בלבד), kind.
 * שימוש: ctx.remindButton?.({ type: 'student', studentId: id, label: name })
 */
export function remindButton(context = null, { size = 'sm', label = 'תזכורת', variant = 'quiet', compact = false, kind = 'reminder', title } = {}) {
  return button(compact ? '' : label, () => openReminderDialog(context, { kind }), { variant, size, iconName: 'bell', ariaLabel: compact ? 'הזכר לי' : undefined,
    title: title ?? 'הזכר לי: תזכורת או משימה, במערכת ובמייל, בסמס או בוואטסאפ' });
}

// ===== פרטי פריט (מהפעמון, מהיומן ומלוח הבקרה) =====
export async function openItem(itemOrId, { onChange = null } = {}) {
  let item = itemOrId;
  if (typeof itemOrId !== 'object') {
    try { item = (await api('GET', `/api/reminders/item?id=${encodeURIComponent(itemOrId)}`)).item; } catch (e) { toast(e.message, { kind: 'error' }); return; }
  }
  const changed = () => { refreshBell(); onChange?.(); };
  const label = contextLabel(item.context, item);
  const facts = el('dl', { class: 'facts' },
    el('dt', {}, 'סוג'), el('dd', {}, KIND_LABEL[item.kind] ?? ''),
    el('dt', {}, 'מתי'), el('dd', {}, whenLabel(item), item.repeat ? ` · ${REPEAT.find(r => r[0] === item.repeat)?.[1]}` : ''),
    item.kind === 'task' ? [el('dt', {}, 'למי'), el('dd', {}, item.userName ?? ''), el('dt', {}, 'נוצרה על ידי'), el('dd', {}, item.createdByName ?? ''), el('dt', {}, 'מצב'), el('dd', {}, STATUS_LABEL[item.status] ?? item.status)] : null,
    item.channels?.length ? [el('dt', {}, 'ערוצים'), el('dd', {}, ['במערכת', ...item.channels.map(c => CHANNEL_LABEL[c])].join(', '))] : null,
    label ? [el('dt', {}, 'קשור ל'), el('dd', {}, el('a', { href: item.link, onclick: () => d.close() }, label))] : null);
  const actions = [];
  let snooze = null;
  if (item.status === 'open' || item.status === 'doing') {
    actions.push(button(item.kind === 'notice' ? 'סגירה' : 'טופל', async () => {
      try { if (item.kind === 'notice') await api('POST', '/api/reminders/seen', { ids: [item.id] }); else await api('POST', '/api/reminders/done', { id: item.id }); d.close(); changed(); } catch (e) { toast(e.message, { kind: 'error' }); }
    }, { variant: 'primary', iconName: 'check' }));
    if (!item.legacy) { snooze = snoozeChoices(item, () => { d.close(); changed(); }); actions.push(snooze.trigger); }
  }
  if (item.canEdit && item.status !== 'cancelled') actions.push(button('עריכה', () => { d.close(); openReminderDialog(null, { item, onSaved: changed }); }, { iconName: 'edit' }));
  if (item.link && item.link !== `/calendar?item=${item.id}`) actions.push(el('a', { class: 'btn btn-secondary', href: item.link, onclick: () => d.close() }, icon('external'), el('span', { class: 'btn-label' }, 'פתיחה')));
  actions.push(button('סגירה', () => d.close(), { variant: 'quiet' }));
  const d = dialog({ title: item.title, size: 'md', body: el('div', { style: { display: 'grid', gap: '14px' } }, facts,
    item.note ? el('p', { class: 'rm-note' }, item.note) : null,
    item.body ? el('pre', { class: 'rm-body', dir: 'auto' }, item.body) : null, snooze?.row), actions });
  return d;
}

/** "הזכר שוב": דחייה לשעה, למחר בבוקר או לשבוע. שורת בחירה שנפתחת בתוך החלונית (תפריט נפתח היה נחתך בשולי החלונית). */
function snoozeChoices(item, done) {
  const run = async (dueAt, minutes) => { try { await api('POST', '/api/reminders/snooze', { id: item.id, dueAt, minutes }); toast('יזכיר שוב'); done(); } catch (e) { toast(e.message, { kind: 'error' }); } };
  const row = el('div', { class: 'chips rm-snooze', role: 'group', 'aria-label': 'מתי להזכיר שוב', hidden: true },
    [['בעוד שעה', () => run(null, 60)], ['בעוד 3 שעות', () => run(null, 180)], ['מחר ב־9:00', () => run(nyInstant(addDays(todayIso(), 1), '09:00').toISOString())], ['בעוד שבוע', () => run(nyInstant(addDays(todayIso(), 7), '09:00').toISOString())]]
      .map(([t, f]) => el('button', { type: 'button', class: 'chip', onclick: f }, t)));
  const trigger = button('הזכר שוב', () => { row.hidden = !row.hidden; if (!row.hidden) row.querySelector('button')?.focus(); }, { iconName: 'clock' });
  return { trigger, row };
}

// ===== הפעמון =====
let bell = null, badge = null, lastIds = new Set(), timer = null, firstLoad = true;
export async function refreshBell() {
  if (!bell) return;
  let r;
  try { r = await api('GET', '/api/reminders/alerts'); } catch { return; }
  badge.textContent = r.count > 99 ? '99+' : String(r.count);
  badge.hidden = !r.count;
  bell.setAttribute('aria-label', r.count ? `תזכורות והודעות: ${r.count} ממתינות` : 'תזכורות והודעות');
  const fresh = r.items.filter(x => !lastIds.has(String(x.id)));
  lastIds = new Set(r.items.map(x => String(x.id)));
  if (!firstLoad && fresh.length) {
    const top = fresh[0];
    toast(`${KIND_LABEL[top.kind] ?? 'תזכורת'}: ${top.title}`, { duration: 9000, action: { label: 'פתיחה', onClick: () => openItem(top) } });
    try { if ('Notification' in window && Notification.permission === 'granted' && document.hidden) (await navigator.serviceWorker?.ready)?.showNotification(top.title, { body: KIND_LABEL[top.kind] ?? '', tag: `rem-${top.id}`, icon: '/icon-192.png', lang: 'he', dir: 'rtl' }); } catch { /* בלי התראה */ }
  }
  firstLoad = false;
  return r;
}

export async function openAlerts() {
  const host = el('div', { class: 'rm-alerts' });
  const draw = async () => {
    const r = await refreshBell() ?? { items: [] };
    host.replaceChildren(r.items.length ? el('ul', { class: 'rm-list' }, r.items.map(item => alertRow(item, draw, () => d.close())))
      : emptyState('checkCircle', 'אין תזכורות שממתינות', 'תזכורות, משימות והודעות שהגיע זמנן יופיעו כאן.'));
  };
  const d = dialog({ title: 'תזכורות והודעות', size: 'md', body: host, actions: [
    button('תזכורת חדשה', () => { d.close(); openReminderDialog(null); }, { variant: 'primary', iconName: 'plus' }),
    button('ליומן', () => { d.close(); go('/calendar'); }, { iconName: 'calendar' }),
    button('סגירה', () => d.close(), { variant: 'quiet' })] });
  await draw();
}

/** שורה ברשימה: סמל, כותרת, מתי, הקשר, ופעולות מהירות */
export function alertRow(item, redraw, closeHost = () => {}) {
  const label = contextLabel(item.context, item);
  return el('li', { class: `rm-item kind-${item.kind}${item.alert ? ' due' : ''}` },
    el('span', { class: 'rm-icon', 'aria-hidden': 'true' }, icon(item.kind === 'task' ? 'checkCircle' : item.kind === 'notice' ? 'info' : 'bell', { size: 18 })),
    el('div', { class: 'rm-main' },
      el('button', { type: 'button', class: 'link-btn rm-title', onclick: () => { closeHost(); openItem(item, { onChange: redraw }); } }, item.title),
      el('span', { class: 'rm-meta muted' }, [whenLabel(item), item.kind === 'task' && !item.mine ? `אצל ${item.userName ?? ''}` : null, item.kind === 'task' && item.mine && item.createdBy !== ctx.me?.id ? `מ${item.createdByName ?? ''}` : null,
        item.kind === 'task' && item.status === 'doing' ? 'בטיפול' : null].filter(Boolean).join(' · ')),
      label ? el('a', { class: 'rm-ctx', href: item.link, onclick: () => closeHost() }, icon(contextIcon(item.context), { size: 14 }), label) : null,
      item.note ? el('span', { class: 'rm-note-line muted' }, item.note) : null),
    el('div', { class: 'row-actions' },
      item.kind === 'notice'
        ? button('', async () => { await api('POST', '/api/reminders/seen', { ids: [item.id] }).catch(() => {}); redraw(); }, { size: 'sm', variant: 'quiet', iconName: 'x', ariaLabel: 'סגירת ההודעה', title: 'סגירה' })
        : button('טופל', async () => { try { await api('POST', '/api/reminders/done', { id: item.id }); redraw(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'check' })));
}

/** הפעמון בסרגל העליון ובדיקה פעם בדקה (וגם כשחוזרים ללשונית) */
export function startBell() {
  const end = document.querySelector('.topbar-end');
  if (!end || bell) return;
  badge = el('span', { class: 'badge rm-badge', hidden: true });
  bell = el('button', { type: 'button', class: 'icon-btn rm-bell', 'aria-label': 'תזכורות והודעות', title: 'תזכורות, משימות והודעות', onclick: () => openAlerts() }, icon('bell'), badge);
  end.insertBefore(bell, end.children[1] ?? null);
  refreshBell();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refreshBell(); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBell(); });
}
