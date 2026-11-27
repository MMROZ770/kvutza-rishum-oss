// כרטיס תלמיד. מפרט: סעיף 4.5. כל לשונית היא כתובת משלה: /student/<מזהה>/<לשונית>.
import { el, api, load, peek, skeleton, icon, button, field, input, select, textarea, tabs, toast, dialog, confirmDialog, emptyState, statusPill, pctBlock, hebrewDatePicker,
  hebrewDate, hebrewDateTime, gregorianLong, weekdayName, weekdayIndex, todayIso, addDays, monthRange, hebrewMonth, REASONS, reasonText, STATUSES, CELL_STATUS, WEEKDAY_LETTERS, loadPref, savePref, savePrefAsDefault,
  canSetPrefDefaults, avatar, phoneLink, emailLink, preparePhoto, menuButton, fileToDataUrl, fileSize, undoToast, relayedText } from '../ui.mjs';
import { withRecent, rememberRecent } from '../recent-values.mjs';
import { ctx } from '../ctx.mjs';
import { intlPhone } from '../phones.mjs';
import { waBadge } from '../wa-badge.mjs';
import { screen } from './common.mjs';
import { go, goBackTo, href, setParams, param } from '../nav.mjs';
import { lookups, studentForm, hebrewBirthText } from './forms.mjs';
import { openCellEditor } from './attendance.mjs';
import { studentNoTag, deleteStudents } from './student-records.mjs';
import { columnLabels } from '../shared/summary-columns.mjs';

const TABS = ['overview', 'details', 'attendance', 'approvals', 'notes', 'documents', 'mail', 'smart', 'status'];

export function render([id, tabRaw = 'overview']) {
  const tab = TABS.includes(tabRaw) ? tabRaw : 'overview';
  const reload = (t = tab) => (t === tab && ctx.softReload && ctx.screenPath === location.pathname ? ctx.softReload() : render([id, t]));
  // עד שהכרטיס המלא מגיע: השם והתמונה מוצגים מיד מרשימת התלמידים שכבר נטענה
  const placeholder = () => {
    const known = peek('/api/students?att=1')?.students.find(x => x.id === id);
    if (!known) return null;
    return el('div', { class: 'page' }, el('section', { class: 'hero student-hero' },
      el('div', { class: 'hero-photo' }, avatar(known, { size: 96, className: 'photo' })),
      el('div', { class: 'hero-main' }, el('div', { class: 'eyebrow' }, 'כרטיס תלמיד'), el('h1', { class: 'page-title', style: { color: '#fff' } }, known.name),
        el('p', { class: 'hero-sub' }, [known.group, known.yeshiva, known.kvutzaYear].filter(Boolean).join(' · ')))), el('div', { class: 'card' }, skeleton(6)));
  };
  return screen('כרטיס תלמיד', async () => {
    const data = await load(`/api/student?id=${encodeURIComponent(id)}`);
    const s = data.student;
    s.name ??= `${s.lastName} ${s.firstName}`;
    ctx.setTitle(s.name);
    ctx.aiContext = { screen: 'כרטיס תלמיד', studentIds: [id] };
    const ov = data.attendance?.overall;
    const canEdit = ctx.can('students.edit');

    const photoInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'בחירת תמונה', onchange: async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try { const img = await preparePhoto(file); await api('POST', '/api/student/photo', { id, ...img }); toast('התמונה עודכנה'); reload(); }
      catch (err) { toast(err.message, { kind: 'error' }); }
    } });
    const hero = el('section', { class: 'hero student-hero' },
      // הורדה והחלפה של התמונה נמצאות בחלונית התמונה המוגדלת. כאן מוצג כפתור רק כשעדיין אין תמונה.
      el('div', { class: 'hero-photo' }, avatar(s, { size: 96, zoom: true, className: 'photo', onReplace: canEdit ? () => photoInput.click() : null }),
        canEdit && !s.photoV ? el('button', { type: 'button', class: 'photo-edit', 'aria-label': 'העלאת תמונה', title: 'העלאת תמונה', onclick: () => photoInput.click() }, icon('plus', { size: 16 })) : null, photoInput),
      el('div', { class: 'hero-main' }, el('div', { class: 'eyebrow' }, 'כרטיס תלמיד', studentNoTag(s.studentNo, { class: 'student-no student-no-hero' })),
        el('h1', { class: 'page-title', tabindex: '-1', style: { color: '#fff' } }, s.fullName ?? `${s.lastName} ${s.firstName}`, s.nickname ? ` (${s.nickname})` : ''),
        s.fullName && s.fullName !== `${s.lastName} ${s.firstName}` ? el('p', { class: 'hero-sub', style: { margin: 0 } }, `שם לתצוגה: ${s.lastName} ${s.firstName}`) : null,
        el('p', { class: 'hero-sub' }, [s.group, s.yeshiva, s.kvutzaYear].filter(Boolean).join(' · ')),
        el('span', { class: `pill ${s.status === 'active' ? 'pill-present' : s.status === 'trial' ? 'pill-late' : 'pill-absent'}`, style: { marginTop: '6px' } }, STATUSES[s.status]), ' ', ctx.trackBadge?.(id)),
      ov ? el('div', { class: 'hero-stat' }, el('div', { class: 'hero-stat-label' }, 'נוכחות מתחילת השנה'), pctBlock(ov, { big: true }), recentLine(data, id)) : null,
      el('div', { class: 'page-actions' },
        canEdit && tab !== 'details' ? button('עריכה', () => go(`/student/${encodeURIComponent(id)}/details`), { iconName: 'edit' }) : null,
        ctx.can('approvals.create') ? button('אישור', async () => { const m = await import('./approvals.mjs'); m.openApprovalForm({ preselected: [id], onSaved: () => reload('approvals') }); }, { iconName: 'file' }) : null,
        ctx.can('messages.send') || ctx.can('sms.inbox') ? button('סמס', () => go(`/student/${encodeURIComponent(id)}/mail`, { ch: 'sms' }), { iconName: 'message' }) : null,
        ctx.remindButton?.({ type: 'student', studentId: id, label: s.name ?? `${s.lastName} ${s.firstName}` }, { size: null, variant: 'secondary' }),
        ctx.trackButton?.(id, s.name ?? `${s.lastName} ${s.firstName}`),
        ctx.can('mail.view') && (s.email || s.family?.fatherEmail || s.family?.motherEmail) ? button('מייל', () => go(`/student/${encodeURIComponent(id)}/mail`, { ch: 'mail' }), { iconName: 'mail' }) : null,
        ctx.can('ai.use') ? menuButton('AI', [
          ['סיכום מלא של התיק', () => ask('כתוב סיכום מלא ומסודר על התלמיד: פרטים עיקריים, נוכחות (כללי ולפי סדר, ודפוסים בולטים), אישורים, הערות, המסמכים בתיק (קרא את טופסי הרישום ואת המלצת ראש הישיבה), התכתבות ומכשיר חכם. סיים במה שדורש טיפול.'), 'file'],
          ['סיכום נוכחות', () => ask('סכם את הנוכחות של התלמיד: אחוז כללי ולפי סדר, ימים או סדרים חלשים, מגמה בשבועות האחרונים, איחורים ואישורים.'), 'table'],
          ['סבירות למכשיר חכם', () => ask('מה ידוע על מכשיר חכם אצל התלמיד? הצג הצהרות, אישור הורים, חסימה, בדיקות טכניות ודירוגים, והסבר על מה ההערכה מבוססת ומה כדאי לברר.'), 'smartphone'],
          ['סיכום ההתכתבות', () => ask('סכם את ההתכתבות במייל עם התלמיד והוריו: מה ביקשו, מה נענה, ומה עוד פתוח.'), 'mail'],
          ['טיוטת הודעה להורים', () => ask('נסח טיוטת הודעה קצרה ומכבדת להורים על מצב הנוכחות של בנם, מבוססת על הנתונים בפועל.'), 'edit'],
        ], { iconName: 'sparkles' }) : null,
        ctx.can('students.delete') ? button('מחיקה', () => deleteStudents([{ id, name: s.name, studentNo: s.studentNo }], { onDone: () => go('/students') }), { iconName: 'trash', variant: 'quiet', title: 'העברה לסל המחזור' }) : null));
    const ask = prompt => ctx.openAssistant({ context: { screen: 'כרטיס תלמיד', studentIds: [id] }, prompt, autoSend: true });

    const docCount = data.documentCount ?? null;
    const items = [['overview', 'סקירה'], ['details', 'פרטים'], ['attendance', 'נוכחות'], ['approvals', `אישורים (${data.approvals.filter(a => !a.cancelled).length})`], ['notes', `הערות (${data.notes.length})`],
      ctx.can('documents.external') || ctx.can('documents.internal') ? ['documents', docCount == null ? 'מסמכים' : `מסמכים (${docCount})`] : null,
      ctx.can('mail.view') || ctx.can('sms.inbox') ? ['mail', 'התכתבות'] : null, ctx.can('smart.view') ? ['smart', 'מכשיר חכם'] : null, ['status', 'סטטוס והיסטוריה']].filter(Boolean);
    const body = el('div', { role: 'tabpanel', class: 'page student-tab' });
    const nav = tabs(items, tab, key => go(`/student/${encodeURIComponent(id)}/${key}`));
    const panels = { overview, details, attendance, approvals, notes, documents, mail: mailTab, smart: smartTab, status };
    await (panels[tab] ?? overview)(body, data, id, reload);
    // "חזרה" מחזיר למסך שממנו נכנסו לכרטיס (עם אותם סינונים ואותה גלילה). גם "אחורה" בדפדפן עובד.
    const origin = ctx.studentOrigin ?? '/students';
    const BACK = { attendance: 'חזרה לטבלת הנוכחות', dashboard: 'חזרה ללוח הבקרה', approvals: 'חזרה לאישורים', smart: 'חזרה למעקב המכשירים', sms: 'חזרה להודעות',
      messages: 'חזרה להודעות', mail: 'חזרה למייל', register: 'חזרה לרישום', students: 'חזרה למסד התלמידים', admin: 'חזרה לניהול', registrars: 'חזרה לרושמים' };
    const backLabel = BACK[origin.split('?')[0].split('/').filter(Boolean)[0] ?? 'students'] ?? 'חזרה';
    const back = el('a', { href: origin, class: 'btn btn-quiet', style: { justifySelf: 'start' }, onclick: e => { e.preventDefault(); goBackTo(origin); } }, icon('chevronRight'), backLabel);
    return el('div', { class: 'page' }, back, hero, nav, body);
  }, { placeholder });
}

/**
 * ליד אחוז השנה: 14 הימים האחרונים, אותו מספר שההורים רואים באזור האישי (שם הוא מופיע מתחת לאחוז השנה), כדי שהמשגיח
 * וההורה יקראו את אותו זוג מספרים. נטען אחרי שהכרטיס מוצג ולא מעכב אותו: מהמסלול של טבלת הנוכחות, לטווח 14 הימים עד היום
 * ולא לפני תחילת השנה (הסדר הראשון בנתוני הכרטיס).
 */
function recentLine(data, id) {
  const line = el('div', { class: 'hero-stat-label hero-stat-recent' }, '14 הימים האחרונים: …');
  const today = todayIso();
  const first = data.slots?.[0]?.date ?? today;
  const from = addDays(today, -13) < first ? first : addDays(today, -13);
  api('GET', `/api/attendance?from=${from}&to=${today}`).then(r => {
    const row = r?.students?.find(x => x.id === id);
    if (!row?.overall || row.overall.primary === '—') { line.textContent = '14 הימים האחרונים: אין רישום'; return; }
    // one percentage only: no "כולל אישורים"
    line.replaceChildren('14 הימים האחרונים: ', el('strong', {}, row.overall.primary));
  }).catch(() => line.remove());
  return line;
}

// ===== סקירה =====
function overview(body, data, id, reload) {
  const s = data.student; const f = s.family ?? {};
  const row = (k, v) => [el('dt', {}, k), el('dd', {}, v == null || v === '' ? el('span', { class: 'muted' }, '—') : v)];
  // טלפון עם "בוואטסאפ · נבדק ..." כשהודעת וואטסאפ אליו נמסרה (src/wa-presence.mjs)
  const waOf = raw => (data.whatsapp?.numbers ?? []).find(n => n.phone === intlPhone(raw));
  const phoneWa = raw => (raw ? el('span', { class: 'phone-wa' }, phoneLink(raw), ' ', waBadge(waOf(raw), { off: true })) : null);
  const active = data.approvals.filter(a => !a.cancelled && a.endsOn >= todayIso());
  // task 6.10: a parent's e-mail or phone that is the student's own, marked next to the field (the staff only: the server sends it
  // only here, never to the portal); the parents' extra phone, which is not in this list, gets a line of its own
  const warns = s.contactWarnings ?? [];
  const sameMark = w => el('span', { class: 'pill pill-late', style: { marginInlineStart: '6px' } }, icon('alert', { size: 13 }), ' ', w.text);
  const withWarn = (value, field) => { const w = warns.find(x => x.field === field); return value && w ? [value, sameMark(w)] : value; };
  // העריכה נעשית בלשונית "פרטים" (בלי חלונית נפרדת). הקישור קופץ ישר לחלק המתאים בטופס.
  const editBtn = section => (ctx.can('students.edit') ? [el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(id)}/details`, { part: section }) }, icon('edit', { size: 16 }), el('span', { class: 'btn-label' }, 'עריכה'))] : null);
  body.append(
    el('div', { class: 'grid-2' },
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'פרטים עיקריים'), el('div', { class: 'card-actions' }, editBtn('student'))), el('div', { class: 'card-body' },
        el('dl', { class: 'facts' }, row('מספר מזהה', studentNoTag(s.studentNo)), row('פלאפון', phoneWa(s.phone)), row('פלאפון נוסף', phoneWa(s.phoneAlt)), row('מייל', s.email ? emailLink(s.email, { studentId: id }) : null),
          row('פנימייה', [s.dormName, s.dormRoom].filter(Boolean).join(' · ')), row('לידה (עברי)', hebrewBirthText(s.birthHebrewManual)), row('לידה (לועזי)', s.birthDate ? gregorianLong(s.birthDate) : null)))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הורים'), el('div', { class: 'card-actions' }, editBtn('family'))), el('div', { class: 'card-body' },
        el('dl', { class: 'facts' }, row('שם האב', f.father), row('טלפון האב', withWarn(phoneWa(f.fatherPhone), 'fatherPhone')), row('מייל האב', withWarn(f.fatherEmail ? emailLink(f.fatherEmail, { studentId: id }) : null, 'fatherEmail')),
          row('שם האם', f.mother), row('טלפון האם', withWarn(phoneWa(f.motherPhone), 'motherPhone')), row('מייל האם', withWarn(f.motherEmail ? emailLink(f.motherEmail, { studentId: id }) : null, 'motherEmail')),
          row('עיר', [f.city, f.country].filter(Boolean).join(', '))),
        warns.filter(w => w.field === 'parentsPhoneAlt').map(w => el('p', { style: { margin: '8px 0 0' } }, `${w.label}: `, phoneLink(f.parentsPhoneAlt), sameMark(w)))))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'נוכחות לפי סדר'), el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(id)}/attendance`) }, 'לכל הנוכחות'))),
      el('div', { class: 'card-body' }, sederTiles(data))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הימים האחרונים'), el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(id)}/attendance`) }, 'לכל הימים'))),
      el('div', { class: 'card-body' }, loadPref('studentDayView', 'table') === 'cards' ? dayCards(data, { max: 8, perRow: 4, onSaved: () => reload() }) : dayTable(data, { limit: 8, onSaved: () => reload() }))),
    el('div', { class: 'grid-2' },
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'אישורים פעילים')), el('div', { class: 'card-body' },
        active.length ? el('ul', { class: 'note-list' }, active.map(a => el('li', {}, el('strong', {}, reasonText(a)), el('span', { class: 'muted' }, ` ${a.startsHebrew} · ${a.startName} – ${a.endsHebrew} · ${a.endName}`)))) : el('p', { class: 'muted' }, 'אין אישורים פעילים.'))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הערות אחרונות')), el('div', { class: 'card-body' },
        data.notes.length ? el('ul', { class: 'note-list' }, data.notes.slice(0, 3).map(noteItem)) : el('p', { class: 'muted' }, 'אין הערות.')))));
  // meetings, exams and summons (public/screens/events-card.mjs), loaded after the card is shown
  const eventsSlot = el('div');
  body.append(eventsSlot);
  import('./events-card.mjs').then(m => eventsSlot.replaceWith(m.studentEventsCard(id, { name: s.name ?? `${s.lastName} ${s.firstName}` }))).catch(() => {});
  // chavrutas per seder, viewed and edited in place (public/screens/chavrutas-card.mjs)
  if (ctx.feature('chavrutas')) {
    const cvSlot = el('div');
    body.append(cvSlot);
    import('./chavrutas-card.mjs').then(m => cvSlot.replaceWith(m.studentChavrutasCard(id))).catch(() => {});
  }
  // round 12: the student's side of the parents' portal (who signs in, blocks, "view as parent"); public/portal.mjs.
  // Round 15: under the chavrutas, as the user asked.
  const portalSlot = ctx.portalPanel?.(id);
  if (portalSlot) body.append(portalSlot);
  // round 12: the admission file (public/adm-student-card.mjs). Shows only for a student who came from an admission file, and only to a user who may see admissions.
  const admSlot = el('div');
  body.append(admSlot);
  import('../adm-student-card.mjs').then(m => admSlot.replaceWith(m.admissionSection(id))).catch(() => {});
}
const noteItem = n => el('li', {}, el('div', { class: 'note-meta' }, el('span', { class: `tag tag-${n.visibility}` }, n.visibility === 'internal' ? 'פנימית' : 'חיצונית'), hebrewDateTime(n.createdAt)), el('p', {}, n.body));

// ===== נוכחות =====
function sederTiles(data) {
  const a = data.attendance;
  if (!a) return emptyState('table', 'אין עדיין נתוני נוכחות', null);
  // each column by its main seder, never by a seder counted in it (public/shared/summary-columns.mjs)
  const names = columnLabels(data.buckets);
  const tile = (label, v, main) => {
    const pct = v.actual != null ? Math.round(v.actual * 100) : v.denominator ? Math.round((v.attended / v.denominator) * 100) : null;
    return el('div', { class: `att-tile${main ? ' att-tile-main' : ''} ${pct == null ? '' : `tone-${v.color ?? 'none'}`}` },
      el('span', { class: 'att-tile-label' }, label), el('strong', { class: 'att-tile-value num' }, pct == null ? '—' : `${pct}%`),
      el('span', { class: 'att-bar', role: 'presentation' }, el('span', { style: { width: `${pct ?? 0}%` } })),
      el('span', { class: 'att-tile-note' }, v.denominator ? `${v.attended} מתוך ${v.denominator} סדרים` : 'אין רישום'));
  };
  // calc-line round: under the percentages, the calculation line (src/attendance.mjs, calcLine, sent with the card)
  return el('div', {}, el('div', { class: 'att-tiles' }, tile('כללי', a.overall, true), Object.entries(a.byBucket).map(([k, v]) => tile(names.get(k)?.name ?? k, v))),
    data.calcLine ? el('p', { class: 'field-hint att-calc', style: { margin: '10px 0 0' } }, data.calcLine) : null);
}

/** כרטיסי ימים, כמו באזור האישי. perRow: כמה כרטיסים בשורה (נשמר כהעדפה אישית). */
function dayCards(data, { max = 28, perRow = 4, from = null, onSaved } = {}) {
  const a = data.attendance;
  const student = { id: data.student.id, name: data.student.name };
  const byDate = new Map();
  (a ? data.slots : []).forEach((sl, i) => {
    const st = CELL_STATUS[a.cells[i]];
    if (!st || (from && sl.date < from)) return;
    if (!byDate.has(sl.date)) byDate.set(sl.date, []);
    byDate.get(sl.date).push({ ...sl, st, minutes: a.minutes?.[i], approved: st === 'late' && !!a.approved?.[i] });
  });
  const dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) return emptyState('table', 'אין נתוני נוכחות בתקופה הזו', null);
  const canFix = ctx.can('attendance.fix_past');
  const host = el('div', { class: 'day-cards', style: { '--per-row': String(perRow) } });
  let shown = 0;
  const moreBtn = button('הצגת ימים נוספים', () => add(), { variant: 'secondary' });
  function add() {
    let lastMonth = host.lastElementChild?.dataset.month ?? null;
    for (const d of dates.slice(shown, shown + max)) {
      const month = hebrewMonth(d).title;
      if (month !== lastMonth && max > 10) { host.append(el('h3', { class: 'day-month', 'data-month': month }, month)); lastMonth = month; }
      const list = byDate.get(d);
      const tone = list.some(x => x.st === 'absent') ? 'absent' : list.some(x => x.st === 'late') ? 'late' : list.every(x => x.st === 'none') ? 'none' : 'present';
      host.append(el('div', { class: `day-card tone-${tone}`, 'data-month': month },
        el('h4', {}, el('span', {}, hebrewDate(d, { style: 'short' })), el('span', { class: 'day-week' }, `יום ${weekdayName(d)}`)),
        el('ul', {}, list.map(x => {
          // round 22: a late seder with an approval shows both
          const pill = statusPill(x.st, [x.minutes != null ? `${x.minutes} דק׳` : '', x.approved ? 'באישור' : ''].filter(Boolean).join(' · ') || null);
          const editable = canFix && x.st !== 'suspended';
          return el('li', {}, el('span', {}, x.name), editable
            ? el('button', { type: 'button', class: 'pill-btn', 'aria-label': `${x.name}, ${hebrewDate(d, { style: 'short' })}. לחץ לתיקון`, onclick: () => openCellEditor({ student, slot: x, status: x.st, minutes: x.minutes, onSaved }) }, pill)
            : pill);
        }))));
    }
    shown += max;
    moreBtn.hidden = shown >= dates.length;
  }
  add();
  return el('div', { style: { display: 'grid', gap: '12px' } }, host, el('div', {}, moreBtn));
}

/**
 * טבלת ימים: שורה לכל יום, עמודה לכל סדר. זו תצוגת ברירת המחדל.
 * כדי שיהיה נוח לקרוא, נוכחות רגילה מסומנת רק ב־✓ ירוק שקט, וכל חריגה (איחור, חיסור, אישור) בולטת כתווית צבעונית.
 * פס צבע בתחילת השורה מראה במבט אחד איזה יום היה חלש, ובסוף השורה מופיע סיכום היום.
 */
function dayTable(data, { from = null, limit = null, onSaved } = {}) {
  const a = data.attendance;
  const student = { id: data.student.id, name: data.student.name };
  const byDate = new Map();
  const colMap = new Map();
  const bucketInfo = new Map((data.buckets ?? []).map((b, i) => [b.id, { ...b, order: i }]));
  (a ? data.slots : []).forEach((sl, i) => {
    const st = CELL_STATUS[a.cells[i]];
    if (!st || (from && sl.date < from)) return;
    const col = sl.bucket && bucketInfo.has(sl.bucket) ? sl.bucket : sl.sederId;
    const info = bucketInfo.get(col);
    if (!colMap.has(col)) colMap.set(col, info ? { sederId: col, name: info.name, shortName: info.shortName, order: info.order } : { ...sl, order: 100 + (sl.order ?? 0) });
    if (!byDate.has(sl.date)) byDate.set(sl.date, new Map());
    // several sedarim of one column on the same day (a seder counted in another): all of them, in the day's order, the main one first
    const day = byDate.get(sl.date);
    if (!day.has(col)) day.set(col, []);
    day.get(col).push({ ...sl, st, minutes: a.minutes?.[i] ?? null, approved: st === 'late' && !!a.approved?.[i], under: col !== sl.sederId ? sl.name : null });
  });
  let dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) return emptyState('table', 'אין נתוני נוכחות בתקופה הזו', null);
  if (limit) dates = dates.slice(0, limit);
  const cols = [...colMap.values()].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
  const canFix = ctx.can('attendance.fix_past');
  const LABEL = { present: 'נוכח', late: 'איחור', absent: 'חסר', approved: 'באישור', none: 'לא התקיים רישום', suspended: 'מושהה' };
  const mark = x => {
    if (x.st === 'present') return el('span', { class: 'dt-ok', 'aria-hidden': 'true' }, '✓');
    if (x.st === 'late') return el('span', { class: 'dt-chip late' }, icon('clock', { size: 13 }), x.minutes != null ? `${x.minutes}׳` : 'איחור', x.approved ? el('span', { class: 'dt-chip approved', style: { marginInlineStart: '4px' } }, 'אישור') : null);
    if (x.st === 'absent') return el('span', { class: 'dt-chip absent' }, 'חסר');
    if (x.st === 'approved') return el('span', { class: 'dt-chip approved' }, 'אישור');
    return el('span', { class: 'dt-none' }, x.st === 'suspended' ? 'מושהה' : '–');
  };
  const rows = [];
  let lastMonth = null;
  for (const d of dates) {
    const day = byDate.get(d);
    const month = hebrewMonth(d).title;
    if (month !== lastMonth && dates.length > 10) rows.push(el('tr', { class: 'dt-month' }, el('th', { colspan: cols.length + 2, scope: 'colgroup' }, month)));
    lastMonth = month;
    const list = [...day.values()].flat();
    const attended = list.filter(x => x.st === 'present' || x.st === 'late').length;
    const counted = list.filter(x => ['present', 'late', 'absent', 'approved'].includes(x.st)).length;
    const tone = list.some(x => x.st === 'absent') ? 'absent' : list.some(x => x.st === 'late') ? 'late' : counted ? 'present' : 'none';
    rows.push(el('tr', { class: `tone-${tone}${weekdayIndex(d) === 0 ? ' week-start' : ''}` },
      el('th', { scope: 'row', class: 'dt-date' }, el('span', {}, hebrewDate(d, { style: 'short' })), el('span', { class: 'dt-week' }, `יום ${weekdayName(d)}`)),
      cols.map(c => {
        const xs = (day.get(c.sederId) ?? []).sort((p, q) => (p.under ? 1 : 0) - (q.under ? 1 : 0));   // the main seder first
        if (!xs.length) return el('td', { class: 'dt-empty' });
        const part = x => {
          const text = `${x.name}, ${hebrewDate(d, { style: 'short' })}: ${LABEL[x.st]}${x.minutes != null ? ` ${x.minutes} דקות` : ''}${x.approved ? ', באישור' : ''}`;
          const under = x.under ? el('small', { class: 'dt-under' }, `סדר ${x.under}`) : null;
          return [canFix && x.st !== 'suspended'
            ? el('button', { type: 'button', class: 'dt-btn', 'aria-label': `${text}. לחץ לתיקון`, title: LABEL[x.st], onclick: () => openCellEditor({ student, slot: x, status: x.st, minutes: x.minutes, onSaved }) }, mark(x))
            : el('span', { title: LABEL[x.st], 'aria-label': text }, mark(x)), under];
        };
        // one seder: as always; several in the column that day: each on a line of its own
        return el('td', {}, xs.length === 1 ? part(xs[0]) : xs.map(x => el('div', { class: 'dt-part', style: { padding: '1px 0' } }, part(x))));
      }),
      el('td', { class: 'dt-sum' }, counted ? [el('span', { class: 'full' }, `${attended} מתוך ${counted}`), el('span', { class: 'short', 'aria-hidden': 'true' }, `${attended}/${counted}`)] : '—')));
  }
  return el('div', { class: 'table-wrap daytable-wrap' }, el('table', { class: 'daytable' },
    el('caption', { class: 'sr-only' }, `רישום יומי של ${student.name}`),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'dt-date' }, 'יום'),
      cols.map(c => el('th', { scope: 'col', title: c.name }, el('span', { class: 'full' }, c.name), el('abbr', { class: 'short', title: c.name }, c.shortName))),
      el('th', { scope: 'col' }, el('span', { class: 'full' }, 'סיכום היום'), el('span', { class: 'short', 'aria-hidden': 'true' }, 'סה״כ')))),
    el('tbody', {}, rows)));
}

function attendance(body, data, id, reload) {
  const ranges = [['30', '30 הימים האחרונים', addDays(todayIso(), -29)], ['month', `חודש ${hebrewMonth(todayIso()).title.split(' ')[0]}`, monthRange(todayIso())[0]], ['year', 'מתחילת השנה', null]];
  let range = ranges.some(r => r[0] === param('range')) ? param('range') : loadPref('studentAttRange', '30');
  let view = ['table', 'cards'].includes(param('view')) ? param('view') : loadPref('studentDayView', 'table');
  let perRow = Math.min(7, Math.max(1, Number(loadPref('dayCardsPerRow', 4)) || 4));
  const host = el('div', {});
  const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'תקופה' });
  const viewSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' });
  const perRowSel = select([1, 2, 3, 4, 5, 6, 7].map(n => [n, `${n} בשורה`]), { value: perRow, 'aria-label': 'כמה כרטיסי ימים בשורה', onchange: e => { perRow = Number(e.target.value); savePref('dayCardsPerRow', perRow); draw(); } });
  const forAll = canSetPrefDefaults() ? button('לכולם', async () => {
    try { await savePrefAsDefault('studentDayView', view); await savePrefAsDefault('dayCardsPerRow', perRow); toast('התצוגה נקבעה כברירת מחדל לכל המשתמשים'); } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'quiet', size: 'sm', title: 'קביעת התצוגה הזו כברירת מחדל לכל המשתמשים' }) : null;
  const draw = () => {
    const from = ranges.find(r => r[0] === range)[2];
    seg.replaceChildren(...ranges.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(range === k), onclick: () => { range = k; savePref('studentAttRange', k); setParams({ range: k }); draw(); } }, label)));
    viewSeg.replaceChildren(...[['table', 'טבלה', 'table'], ['cards', 'כרטיסים', 'grid']].map(([k, label, ic]) => el('button', { type: 'button', title: label, 'aria-label': `תצוגת ${label}`, 'aria-pressed': String(view === k),
      onclick: () => { view = k; savePref('studentDayView', k); setParams({ view: k === 'table' ? null : k }); draw(); } }, icon(ic, { size: 18 }))));
    perRowSel.hidden = view !== 'cards';
    host.replaceChildren(view === 'cards' ? dayCards(data, { max: 28, perRow, from, onSaved: () => reload('attendance') }) : dayTable(data, { from, onSaved: () => reload('attendance') }));
  };
  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'סיכום מתחילת השנה')), el('div', { class: 'card-body' }, sederTiles(data))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'רישום יומי'), el('div', { class: 'card-actions' }, seg, viewSeg, perRowSel, forAll)),
      el('div', { class: 'card-body' }, ctx.can('attendance.fix_past') ? el('p', { class: 'field-hint', style: { marginTop: 0 } }, 'לחיצה על משבצת פותחת תיקון או מתן אישור.') : null, host)),
    // round 22: marks that reached the server through the Bluetooth mesh (another device carried them): only when there are any
    ...(data.relayed?.length ? [el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, icon('bluetooth', { size: 18 }), ' הגיעו דרך רשת הבלוטוס')),
      el('div', { class: 'card-body' }, el('ul', { style: { margin: 0, paddingInlineStart: '18px', display: 'grid', gap: '4px' } }, data.relayed.map(r => el('li', {},
        el('strong', {}, `${r.seder ?? ''} · ${r.dateHebrew}`), ` (${({ present: 'נוכח', late: 'איחור', absent: 'חסר', clear: 'ניקוי' })[r.status] ?? r.status}): `,
        relayedText(r))))))] : []));
  draw();
}

// ===== פרטים =====
async function details(body, data, id, reload) {
  const canEdit = ctx.can('students.edit');
  const form = studentForm(data.student, await lookups(), { canEdit });
  const save = button('שמירת שינויים', async () => {
    if (!form.validate()) { toast('יש שדות שצריך לתקן', { kind: 'error' }); return; }
    try { const n = await form.save(id); if (n) { toast('הפרטים נשמרו'); reload('details'); } }
    catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'primary' });
  save.disabled = true;
  const onEdit = () => { save.disabled = !form.dirty(); };
  form.node.addEventListener('input', onEdit); form.node.addEventListener('change', onEdit);
  body.append(el('form', { class: 'page', novalidate: true, onsubmit: e => e.preventDefault() }, form.node,
    canEdit ? el('div', { class: 'form-actions sticky-actions' }, save, el('span', { class: 'muted' }, 'כל שינוי נרשם ביומן הפעולות')) : el('p', { class: 'muted' }, 'אין לך הרשאה לערוך את הפרטים.')));
  // הגעה מכפתור "עריכה" בסקירה: גלילה לחלק המבוקש
  if (param('part') === 'family') requestAnimationFrame(() => [...form.node.querySelectorAll('legend')].find(l => l.textContent === 'הורים')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

// ===== אישורים =====
function approvals(body, data, id, reload) {
  body.append(...[
    ctx.can('approvals.create') ? el('div', {}, button('אישור חדש', async () => { const m = await import('./approvals.mjs'); m.openApprovalForm({ preselected: [id], onSaved: () => reload('approvals') }); }, { variant: 'primary', iconName: 'plus' })) : null,
    data.approvals.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['סיבה', 'מ־', 'עד', 'הערה', 'הערה פנימית', 'מצב', ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, data.approvals.map(a => el('tr', { class: a.cancelled ? 'row-muted' : '' },
        el('td', {}, reasonText(a), a.recurrence?.length ? el('div', { class: 'muted' }, `חוזר: ${a.recurrence.map(w => WEEKDAY_LETTERS[w]).join(' ')}`) : null,
          (a.studentIds?.length ?? 1) > 1 ? el('div', { class: 'muted' }, `אישור משותף ל־${a.studentIds.length} תלמידים`) : null),
        el('td', {}, `${a.startsHebrew} · ${a.startName}`),
        el('td', {}, `${a.endsHebrew} · ${a.endName}`), el('td', {}, a.noteParents ?? ''), el('td', {}, a.noteInternal ?? ''),
        el('td', {}, a.cancelled ? el('span', { class: 'pill pill-none' }, 'בוטל') : a.endsOn < todayIso() && !(a.recurrenceUntil >= todayIso()) ? el('span', { class: 'pill pill-none' }, 'הסתיים') : el('span', { class: 'pill pill-approved' }, 'פעיל')),
        el('td', {}, ctx.can('approvals.create') ? el('div', { class: 'row-actions' }, a.cancelled
          ? button('שחזור', async () => { try { await api('POST', '/api/approvals/restore', { id: a.id }); toast('האישור שוחזר'); reload('approvals'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'quiet', size: 'sm', iconName: 'undo' })
          : [button('עריכה', async () => { const m = await import('./approvals.mjs'); m.openApprovalForm({ edit: a, onSaved: () => reload('approvals') }); }, { variant: 'quiet', size: 'sm', iconName: 'edit' }),
            button('ביטול', async () => { const m = await import('./approvals.mjs'); if (await m.cancelApprovalFlow(a, a.studentIds?.length ?? 1, { onUndone: () => reload('approvals') })) reload('approvals'); }, { variant: 'quiet', size: 'sm' })]) : null)))))) : el('div', { class: 'card' }, emptyState('file', 'אין אישורים', null))].filter(Boolean));
}

// ===== הערות =====
function notes(body, data, id, reload) {
  const text = textarea({ maxlength: 4000 });
  const vis = select([['internal', 'פנימית: לצוות בלבד'], ['external', 'חיצונית: תוצג להורים באזור האישי']]);
  body.append(...[
    ctx.can('notes.add') ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הערה חדשה')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      field('ההערה', text, { required: true }), field('סיווג', vis, { hint: 'ברירת המחדל: פנימית. הערה פנימית נשמרת מוצפנת.' }),
      el('div', { class: 'form-actions' }, button('הוספת הערה', async () => {
        if (!text.value.trim()) { toast('ההערה ריקה', { kind: 'error' }); return; }
        if (vis.value === 'external' && !(await confirmDialog({ title: 'הערה חיצונית', message: 'ההערה תוצג להורים באזור האישי. להמשיך?', confirmLabel: 'כן, להוסיף' }))) return;
        try { await api('POST', '/api/student/note', { id, text: text.value, visibility: vis.value }); toast('ההערה נוספה'); reload('notes'); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary' })))) : null,
    data.notes.length ? el('ul', { class: 'note-list' }, data.notes.map(n => el('li', {},
      el('div', { class: 'note-meta' }, el('span', { class: `tag tag-${n.visibility}` }, n.visibility === 'internal' ? 'פנימית' : 'חיצונית'), el('span', {}, hebrewDateTime(n.createdAt)),
        ctx.can('classification.change') ? button(n.visibility === 'internal' ? 'הפוך לחיצונית' : 'הפוך לפנימית', async () => {
          const to = n.visibility === 'internal' ? 'external' : 'internal';
          const ok = await confirmDialog({ title: 'שינוי סיווג', message: to === 'external' ? 'ההערה תוצג להורים באזור האישי. להמשיך?' : 'ההערה תוסתר מההורים ותישמר מוצפנת. להמשיך?', confirmLabel: 'שינוי סיווג', danger: to === 'external' });
          if (!ok) return;
          try { await api('POST', '/api/student/note/classify', { noteId: n.id, visibility: to, confirm: true }); toast('הסיווג שונה'); reload('notes'); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', size: 'sm' }) : null,
        // מחיקה: מי שכתב את ההערה, או מנהל. עם "בטל" לכמה שניות; בלי היכולת הזו, שאלה לפני המחיקה.
        ctx.can('students.edit') && (n.mine || ctx.can('classification.change')) ? button('מחיקה', async () => {
          if (!ctx.feature('undo_toast') && !(await confirmDialog({ title: 'מחיקת הערה', message: 'ההערה תימחק מהתיק.', confirmLabel: 'מחיקה', danger: true }))) return;
          try {
            await api('POST', '/api/student/note/delete', { id: n.id });
            undoToast('ההערה נמחקה', () => api('POST', '/api/student/note/restore', { id: n.id }), { onUndone: () => reload('notes'), undoneMessage: 'ההערה הוחזרה' });
            reload('notes');
          } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', size: 'sm', iconName: 'trash', ariaLabel: 'מחיקה מהתיק' }) : null),
      el('p', {}, n.body)))) : el('div', { class: 'card' }, emptyState('message', 'אין הערות', null))].filter(Boolean));
}

// ===== מסמכים =====
/** שינוי שם, סוג או סיווג של מסמך. שינוי סיווג משפיע מיד על מה שההורים רואים באזור האישי. */
function editDocument(d, r, onSaved) {
  const title = input({ maxlength: 160, value: d.title });
  const category = select(r.categories.map(c => [c, c]), { value: r.categories.includes(d.category) ? d.category : 'אחר' });
  const vis = select([['external', 'חיצוני: מוצג להורים באזור האישי'], ['internal', 'פנימי: לצוות בלבד']], { value: d.visibility, disabled: !r.canClassify });
  const dlg = dialog({ title: 'עריכת מסמך', size: 'sm', body: el('div', { style: { display: 'grid', gap: '12px' } },
    field('שם המסמך', title, { required: true }), field('סוג', category),
    field('סיווג', vis, { hint: r.canClassify ? 'מסמך שהופך ל"פנימי" נעלם מהאזור האישי מיד, ומסמך שהופך ל"חיצוני" מופיע בו.' : 'שינוי סיווג דורש הרשאה מיוחדת.' })),
  actions: [button('שמירה', async () => {
    if (!title.value.trim()) { toast('צריך לתת שם למסמך', { kind: 'error' }); return; }
    const changed = vis.value !== d.visibility;
    if (changed && !(await confirmDialog({ title: 'שינוי סיווג', danger: vis.value === 'external',
      message: vis.value === 'external' ? `המסמך "${d.title}" יוצג להורים באזור האישי. להמשיך?` : `המסמך "${d.title}" יוסתר מההורים ויישמר לצוות בלבד. להמשיך?`, confirmLabel: 'כן, לשנות' }))) return;
    try {
      await api('POST', '/api/documents/update', { id: d.id, title: title.value, category: category.value, ...(changed ? { visibility: vis.value, confirm: true } : {}) });
      dlg.close(); toast('המסמך עודכן'); onSaved?.();
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'primary' }), button('ביטול', () => dlg.close(), { variant: 'quiet' })] });
}

async function documents(body, data, id, reload) {
  const r = await load(`/api/documents?studentId=${encodeURIComponent(id)}`);
  const title = input({ maxlength: 160 });
  const category = select(r.categories.map(c => [c, c]));
  const vis = select([['internal', 'פנימי: לצוות בלבד (נשמר מוצפן)'], ['external', 'חיצוני: מותר להציג להורים']], { disabled: !r.canInternal, value: r.canInternal ? 'internal' : 'external' });
  const file = el('input', { type: 'file', class: 'input', accept: '.pdf,.jpg,.jpeg,.png,.webp,.txt,.doc,.docx' });
  file.addEventListener('change', () => { if (file.files[0] && !title.value) title.value = file.files[0].name.replace(/\.[^.]+$/, ''); });
  const icons = { 'application/pdf': 'file' };
  body.append(...[
    r.canUpload ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'העלאת מסמך')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('div', { class: 'form-grid' }, field('קובץ', file, { hint: 'PDF, תמונה, Word או טקסט. עד 15MB.', required: true }), field('שם המסמך', title, { required: true }), field('סוג', category),
        field('סיווג', vis, { hint: 'חיצוני: מוצג להורים באזור האישי. פנימי: לצוות בלבד, נשמר מוצפן. מי שמורשה יכול לשנות את הסיווג אחר כך.' })),
      el('div', { class: 'form-actions' }, button('העלאה', async () => {
        const f = file.files[0];
        if (!f) { toast('צריך לבחור קובץ', { kind: 'error' }); return; }
        if (f.size > 15_000_000) { toast('הקובץ גדול מדי (עד 15MB)', { kind: 'error' }); return; }
        if (!title.value.trim()) { toast('צריך לתת שם למסמך', { kind: 'error' }); return; }
        if (vis.value === 'external' && !(await confirmDialog({ title: 'מסמך חיצוני', message: 'מסמך חיצוני מוצג להורים באזור האישי. להמשיך?', confirmLabel: 'כן, להעלות' }))) return;
        try { await api('POST', '/api/documents/upload', { studentId: id, title: title.value, category: category.value, visibility: vis.value, dataUrl: await fileToDataUrl(f) }); toast('המסמך הועלה'); reload('documents'); }
        catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary', iconName: 'upload', busyLabel: 'מעלה…' })))) : null,
    r.documents.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['מסמך', 'סוג', 'סיווג', 'הועלה', 'גודל', ''].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, r.documents.map(d => el('tr', {},
        el('th', { scope: 'row' }, el('a', { href: `/api/document?id=${encodeURIComponent(d.id)}`, target: '_blank', rel: 'noopener', class: 'name-cell' }, icon(icons[d.mime] ?? (d.mime.startsWith('image/') ? 'image' : 'file')), el('span', {}, d.title))),
        el('td', {}, d.category ?? ''), el('td', {}, el('span', { class: `tag tag-${d.visibility}` }, d.visibility === 'internal' ? 'פנימי' : 'חיצוני')),
        el('td', {}, d.createdAt ? hebrewDate(String(d.createdAt).slice(0, 10)) : null, d.by ? el('div', { class: 'muted' }, d.by) : null), el('td', { class: 'num' }, fileSize(d.size)),
        el('td', {}, el('div', { class: 'row-actions' },
          el('a', { class: 'btn btn-quiet btn-sm', href: `/api/document?id=${encodeURIComponent(d.id)}&download=1`, download: '' }, icon('download', { size: 16 }), 'הורדה'),
          ctx.can('ai.use') ? button('סיכום', () => ctx.openAssistant({ context: { screen: 'כרטיס תלמיד', studentIds: [id] }, prompt: `קרא את המסמך "${d.title}" (document_id: ${d.id}) מהתיק של התלמיד וסכם את עיקריו.`, autoSend: true }), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null,
          r.canUpload ? button('עריכה', () => editDocument(d, r, () => reload('documents')), { variant: 'quiet', size: 'sm', iconName: 'edit' }) : null,
          r.canUpload ? button('מחיקה', async () => {
            if (!(await confirmDialog({ title: 'מחיקת מסמך', message: `המסמך "${d.title}" יוסר מהתיק. הפעולה נרשמת ביומן.`, confirmLabel: 'מחיקה', danger: true }))) return;
            try { await api('POST', '/api/documents/delete', { id: d.id }); toast('המסמך נמחק'); reload('documents'); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm', iconName: 'trash' }) : null))))))) : el('div', { class: 'card' }, emptyState('file', 'אין מסמכים בתיק', r.canUpload ? 'אפשר להעלות מסמך בטופס שלמעלה.' : null))].filter(Boolean));
}

// ===== התכתבות ומכשיר חכם: הלוחות עצמם מוגדרים במסכים שלהם =====
async function mailTab(body, data, id) {
  const m = await import('./correspondence.mjs');
  body.append(await m.correspondencePanel(data.student));
}
async function smartTab(body, data, id, reload) {
  const m = await import('./smart.mjs');
  body.append(await m.studentSmartPanel(data.student, () => reload('smart')));
}

// ===== סטטוס =====
function status(body, data, id, reload) {
  const st = select(Object.entries(STATUSES), { value: data.student.status });
  const from = hebrewDatePicker({ label: 'החל מתאריך' });
  const until = hebrewDatePicker({ label: 'עד תאריך', allowEmpty: true, value: null });
  const reason = input({ maxlength: 300 });
  const remove = async p => {
    const ok = await confirmDialog({ title: 'הסרה מההיסטוריה', message: `השורה "${p.label}" מ${hebrewDate(p.startsOn)}${p.endsOn ? ` עד ${hebrewDate(p.endsOn)}` : ''} תוסר, והאחוזים יחושבו מחדש כאילו לא הוזנה.`, confirmLabel: 'הסרה', danger: true });
    if (!ok) return;
    try { await api('POST', '/api/student/status/delete', { periodId: p.id }); toast('השורה הוסרה'); reload('status'); } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  body.append(...[
    ctx.can('students.edit') ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'שינוי סטטוס')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('div', { class: 'form-grid' }, field('סטטוס חדש', st), field('החל מתאריך', from, { hint: 'אפשר תאריך שעבר או תאריך עתידי' }),
        field('עד תאריך (לא חובה)', until, { hint: 'מהיום שאחריו חוזר הסטטוס הקודם. בלי תאריך: עד שינוי נוסף' }), field('סיבה', withRecent(reason, 'statusReason'))),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'רישום נוכחות בזמן השהיה לא נספר באחוזים. הוא כן מוצג בטבלה ובלוח הבקרה, כסימן שהתלמיד חזר.'),
      el('div', { class: 'form-actions' }, button('עדכון סטטוס', async () => {
        if (until.value && until.value < from.value) { toast('תאריך הסיום מוקדם מתאריך ההתחלה', { kind: 'error' }); return; }
        const ok = await confirmDialog({ title: 'עדכון סטטוס', message: `הסטטוס יהיה "${STATUSES[st.value]}" מ${hebrewDate(from.value)}${until.value ? ` עד ${hebrewDate(until.value)} (כולל)` : ''}.${st.value === 'suspended' ? ' רישום מתקופת ההשהיה לא ייספר באחוזים, והגישה לאזור האישי תיחסם בתקופה הזו.' : ''}`, confirmLabel: 'עדכון' });
        if (!ok) return;
        try {
          const r = await api('POST', '/api/student/status', { id, status: st.value, startsOn: from.value, endsOn: until.value || null, reason: reason.value });
          rememberRecent('statusReason', reason.value);
          undoToast('הסטטוס עודכן', r.periodId ? () => api('POST', '/api/student/status/delete', { periodId: r.periodId }) : null, { onUndone: () => reload('status'), undoneMessage: 'הסטטוס הקודם חזר' });
          reload('status');
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary' })))) : null,
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'היסטוריית סטטוס')), el('div', { class: 'card-body' },
      el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['סטטוס', 'החל מ־', 'עד', 'סיבה', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, data.statusHistory.map((p, i) => el('tr', {}, el('td', {}, p.label), el('td', {}, hebrewDate(p.startsOn)),
          el('td', {}, p.endsOn ? hebrewDate(p.endsOn) : i === 0 ? 'בתוקף' : hebrewDate(addDays(data.statusHistory[i - 1].startsOn, -1))), el('td', {}, p.reason ?? ''),
          el('td', {}, ctx.can('students.edit') && data.statusHistory.length > 1 && !p.fromImport ? button('הסרה', () => remove(p), { variant: 'quiet', size: 'sm' }) : null)))))))].filter(Boolean));
}
