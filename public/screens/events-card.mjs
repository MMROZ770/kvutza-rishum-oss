// כרטיס תלמיד: האסיפות והמבחנים שלו (הוזמן, נכח, ציון, סריקה), ליד הקריאות למשגיח. נטען ברקע, אחרי שהכרטיס כבר מוצג.
import { el, load, api, icon, emptyState, skeleton, statusPill, hebrewDate, hebrewDateTime, button, confirmDialog, toast } from '../ui.mjs';
import { href } from '../nav.mjs';
import { ctx } from '../ctx.mjs';
import { ensureEventStyles } from './events.mjs';

const MARK = { present: 'present', late: 'late', absent: 'absent' };

export function studentEventsCard(studentId, { name = '' } = {}) {
  ensureEventStyles();
  const body = el('div', { class: 'card-body' }, skeleton(3));
  const actions = el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: '/events' }, icon('calendar', { size: 16 }), el('span', { class: 'btn-label' }, 'לכל האסיפות')));
  const card = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'אסיפות, מבחנים וקריאות למשגיח'), actions), body);
  const canGrade = (ctx.can('grades.manage') || ctx.can('events.manage')) && ctx.feature('grades_grid');
  const canManage = ctx.can('events.manage');
  const url = `/api/events/student?id=${encodeURIComponent(studentId)}`;
  const reload = () => load(url, { fresh: true }).then(fill).catch(() => {});
  // round 15 (the user: "he only managed to delete the scan, not cancel the grade"): per exam, cancel the grade or take the student off the exam
  const rowActions = e => {
    if (e.kind !== 'exam') return [];
    const out = [];
    if (canGrade && e.grade != null) out.push(button('מחיקת הציון', async () => {
      if (!(await confirmDialog({ title: 'מחיקת הציון', message: `הציון ${e.grade} ב"${e.title}" יימחק (גם מהאזור האישי). הסריקה, אם יש, נשארת בתיק האישי ונמחקת שם בנפרד.`, confirmLabel: 'מחיקת הציון', danger: true }))) return;
      try { await api('POST', '/api/events/grade', { id: e.id, studentId, grade: null, note: '' }); toast('הציון נמחק'); reload(); } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { size: 'sm', variant: 'quiet', iconName: 'trash' }));
    if (canManage) out.push(button('הסרה מהמבחן', async () => {
      if (!(await confirmDialog({ title: 'הסרה מהמבחן', message: `התלמיד יוסר מ"${e.title}", והמבחן והציון שלו לא יוצגו יותר (גם לא באזור האישי). כדי למחוק את המבחן לכל התלמידים: בדף המבחן, עוד ← מחיקת המבחן.`, confirmLabel: 'הסרה', danger: true }))) return;
      try { await api('POST', '/api/events/invitees', { id: e.id, remove: [studentId] }); toast('התלמיד הוסר מהמבחן'); reload(); } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { size: 'sm', variant: 'quiet', iconName: 'x' }));
    return out;
  };
  const fill = data => {
    // הזנת ציונים לתלמיד הזה בכל המבחנים שלו (ומשם לטבלה של מבחן שלם)
    actions.querySelector('.sg-open')?.remove();
    if (canGrade) {
      const b = button('הזנת ציונים', async () => { const m = await import('./grades-grid.mjs'); await m.openStudentGrades({ studentId, name, events: data.events, onChange: reload }); }, { size: 'sm', iconName: 'edit' });
      b.classList.add('sg-open');
      actions.prepend(b);
    }
    if (!data.events.length && !data.summons.length) { body.replaceChildren(el('p', { class: 'muted', style: { margin: 0 } }, 'לא הוזמן עדיין לאסיפה או למבחן, ולא נקרא למשגיח.')); return; }
    const graded = data.events.filter(e => e.kind === 'exam' && e.grade != null && !e.cancelled);
    const avg = graded.length ? Math.round(graded.reduce((a, e) => a + (e.grade / (e.maxGrade || 100)) * 100, 0) / graded.length) : null;
    body.replaceChildren(...[
      avg != null ? el('p', { class: 'ev-avg' }, 'ממוצע ציונים: ', el('strong', {}, `${avg}`), el('span', { class: 'muted' }, ` (${graded.length} מבחנים, באחוזים)`)) : null,
      data.events.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data ev-student' },
        el('thead', {}, el('tr', {}, ['תאריך', 'אסיפה / מבחן', 'נוכחות', 'ציון', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, data.events.map(e => el('tr', { class: e.cancelled ? 'row-muted' : '' },
          el('td', {}, hebrewDate(e.date, { style: 'short' }), e.time ? el('span', { class: 'muted' }, ` ${e.time}`) : null),
          el('th', { scope: 'row' }, el('a', { href: href(`/events/${encodeURIComponent(e.id)}`) }, el('span', { class: `tag ev-kind ev-kind-${e.kind}` }, e.kindLabel), ' ', e.title), e.cancelled ? el('span', { class: 'tag tag-internal' }, 'בוטל') : null),
          el('td', {}, e.attendance ? statusPill(MARK[e.attendance], e.attendance === 'late' && e.lateMinutes != null ? `${e.lateMinutes} דק׳` : null) : e.date > data.today ? el('span', { class: 'muted' }, 'הוזמן') : statusPill('unmarked')),
          el('td', {}, e.kind === 'exam' ? (e.grade != null ? el('span', { title: e.gradeNote ?? '' }, el('bdi', { dir: 'ltr' }, el('strong', {}, String(e.grade)), el('span', { class: 'muted' }, `/${e.maxGrade}`)), e.gradeNote ? el('div', { class: 'muted ev-grade-note' }, e.gradeNote) : null) : el('span', { class: 'muted' }, '—')) : ''),
          el('td', { class: 'ev-row-actions' }, e.documentId ? el('a', { class: 'btn btn-quiet btn-sm', href: `/api/document?id=${encodeURIComponent(e.documentId)}`, target: '_blank', rel: 'noopener' }, icon('file', { size: 16 }), 'סריקה') : null, ...rowActions(e))))))) : null,
      data.summons.length ? el('div', {}, el('h3', { class: 'mini-title' }, 'קריאות למשגיח'),
        el('ul', { class: 'note-list' }, data.summons.map(s => el('li', {},
          el('div', { class: 'note-meta' }, el('span', { class: `tag ${s.appeared === true ? 'ev-tag-present' : s.appeared === false ? 'ev-tag-absent' : ''}` }, s.appeared === true ? 'ניגש' : s.appeared === false ? 'לא ניגש' : 'טרם עודכן'), hebrewDateTime(s.at)),
          el('p', {}, s.messageId ? el('a', { href: href('/sms', { tab: 'history', message: s.messageId }) }, s.title) : s.title, s.recommendation ? el('span', { class: 'muted' }, ` · ${s.recommendation}`) : null))))) : null].filter(Boolean));
  };
  load(url).then(fill, err => { body.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את האסיפות והמבחנים', err.message)); });
  return card;
}
