// האזור האישי בכרטיס התלמיד: מי מהמשפחה נכנס ומתי, מה חסום, מה ממתין, וכפתור "תצוגה כהורה".
// (המסך המלא: public/screens/portal.mjs.) נטען פעם אחת מ־app.mjs; הכרטיס משתמש ב־ctx.portalButton וב־ctx.portalPanel.
import { el, api, icon, button, toast, hebrewDateTime, confirmDialog } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { href } from './nav.mjs';

const on = () => ctx.feature('portal_card');
const BLOCK_SHORT = { access: 'כניסה', edit: 'עריכה' };

async function preview(studentId) {
  const m = await import('./screens/portal.mjs');
  return m.openPreview(studentId);
}

function panel(studentId) {
  const host = el('section', { class: 'card pt-student', hidden: true, 'aria-label': 'האזור האישי של התלמיד' });
  async function draw() {
    let d;
    try { d = await api('GET', `/api/portal/student?id=${encodeURIComponent(studentId)}`); } catch { host.hidden = true; return; }
    host.hidden = false;
    const toggle = async (account, mode, blocked) => {
      if (blocked && !(await confirmDialog({ title: `חסימת ${d.modes[mode]}`, message: `${account ? account.label : 'כל החשבונות של התיק'}: ${d.modes[mode]} ייחסם מיד, גם אם הוא מחובר עכשיו.`, confirmLabel: 'חסימה', danger: true }))) return;
      try { await api('POST', '/api/portal/blocks', { studentId, viewer: account?.viewer, mode, blocked }); toast(blocked ? 'נחסם' : 'החסימה שוחררה'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
    };
    host.replaceChildren(
      el('header', { class: 'card-head' }, el('h2', {}, 'האזור האישי'), el('div', { class: 'card-actions' },
        el('span', { class: `pill ${d.open === 'open' ? 'pill-present' : d.open === 'pilot' ? 'pill-late' : 'pill-absent'}`, title: 'המצב של האזור האישי כולו' }, d.openText),
        d.staffLogin ? button('תצוגה כהורה', () => preview(studentId), { iconName: 'eye', size: 'sm', title: 'פותח את האזור האישי בלשונית חדשה, עם התיק הזה, כפי שההורים רואים אותו' }) : null)),
      el('div', { class: 'card-body' },
        d.accounts.length ? el('ul', { class: 'pt-list' }, d.accounts.map(a => el('li', { class: 'pt-row' },
          el('div', { class: 'pt-row-main' },
            el('div', { class: 'pt-row-title' }, el('strong', {}, a.label), el('span', { class: 'muted', dir: 'ltr' }, a.text),
              !a.active ? el('span', { class: 'pill pill-none', title: 'התלמיד אינו פעיל, או שהכתובת כבר לא בכרטיס' }, 'לא נכנס') : null,
              d.open === 'pilot' ? el('span', { class: `pill ${a.pilot ? 'pill-present' : 'pill-none'}` }, a.pilot ? 'בפיילוט' : 'לא בפיילוט') : null,
              a.blocked.map(m => el('span', { class: 'pill pill-absent' }, `חסום: ${BLOCK_SHORT[m]}`))),
            el('p', { class: 'muted' }, [a.lastSeen ? `נכנס לאחרונה: ${hebrewDateTime(a.lastSeen)} (${a.visits} פעמים)` : 'עוד לא נכנס',
              a.notifications ? `סיכום נוכחות: ${a.notifications.frequencyText}, ${a.notifications.time}${a.notifications.source === 'default' ? ' (ברירת המחדל)' : ''}` : null].filter(Boolean).join(' · '))),
          d.canManage ? el('div', { class: 'row-actions' }, Object.keys(d.modes).map(m => { const blocked = a.blocked.includes(m) && !d.fileBlocked.includes(m);
            return d.fileBlocked.includes(m) ? null : button(blocked ? `שחרור ${BLOCK_SHORT[m]}` : `חסימת ${BLOCK_SHORT[m]}`, () => toggle(a, m, !blocked), { variant: 'quiet', size: 'sm' }); })) : null)))
          : el('p', { class: 'muted' }, 'אין בכרטיס מייל של ההורים או של התלמיד, ולכן אף אחד מהמשפחה לא יכול להיכנס לאזור האישי.'),
        // קבוצה שסגורה להורים (למשל "בוגרי קבוצה"): רק התלמיד נכנס; להורים של התלמיד הזה אפשר להתיר כניסה כשיש סיבה
        d.parentsOff ? el('p', { class: d.parentsOff.allowed ? 'muted' : 'pt-flags' }, d.parentsOff.allowed ? null : icon('alert', { size: 15 }),
          d.parentsOff.allowed ? `בקבוצה "${d.parentsOff.group}" ההורים לא נכנסים, אבל להורים של התלמיד הזה הותר להיכנס.` : `בקבוצה "${d.parentsOff.group}" רק התלמיד עצמו נכנס; ההורים לא.`,
          d.canManage ? button(d.parentsOff.allowed ? 'ביטול ההיתר להורים' : 'להתיר להורים של התלמיד הזה להיכנס', async () => {
            if (!d.parentsOff.allowed && !(await confirmDialog({ title: 'כניסה להורים של התלמיד', confirmLabel: 'להתיר', message: `ההורים של התלמיד יוכלו להיכנס לאזור האישי ולראות את הכרטיס שלו, למרות שבקבוצה "${d.parentsOff.group}" ההורים לא נכנסים. הודעות לקבוצה ימשיכו להגיע לתלמיד בלבד.` }))) return;
            try { await api('POST', '/api/portal/parents-allowed', { studentId, allowed: !d.parentsOff.allowed }); toast(d.parentsOff.allowed ? 'ההיתר בוטל' : 'ההורים יכולים להיכנס'); await draw(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm' }) : null) : null,
        d.fileBlocked.length ? el('p', { class: 'pt-flags' }, icon('alert', { size: 15 }), `חסום לכל התיק: ${d.fileBlocked.map(m => d.modes[m]).join(', ')}`,
          d.canManage ? d.fileBlocked.map(m => button(`שחרור ${BLOCK_SHORT[m]}`, () => toggle(null, m, false), { variant: 'quiet', size: 'sm' })) : null) : null,
        el('div', { class: 'row-actions' },
          d.pendingEdits && ctx.can('students.edit') ? el('a', { class: 'btn btn-sm', href: href('/portal/edits') }, icon('edit', { size: 16 }), el('span', {}, d.pendingEdits === 1 ? 'עריכה אחת ממתינה לאישור' : `${d.pendingEdits} עריכות ממתינות לאישור`)) : null,
          ctx.can('audit.view') ? el('a', { class: 'btn btn-quiet btn-sm', href: href('/portal/log', { student: studentId }) }, icon('history', { size: 16 }), el('span', {}, 'יומן הפעילות של התיק')) : null)));
  }
  draw();
  return host;
}

export function startPortal() {
  if (!ctx.can('students.view_full')) return;
  if (!document.getElementById('portal-css')) document.head.append(el('link', { id: 'portal-css', rel: 'stylesheet', href: '/portal.css' }));
  ctx.portalPanel = id => (on() ? panel(id) : null);
}
