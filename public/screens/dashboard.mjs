// לוח הבקרה (מסך הבית). מפרט: סעיף 4.1.
// כל משתמש מסדר לעצמו את הלוח: אילו משבצות ורשימות, באיזה סדר, ועם אילו פרמטרים וכללים ("התאמה אישית").
// בלי בחירה מוצג הלוח שהאדמין קבע לכולם, ובלי זה ברירת המחדל של המערכת, שהיא בדיוק הלוח כפי שהיה.
import { el, load, icon, button, card, emptyState, hebrewDate, timeHM, avatar, addDays, loadPref, savePref, dialog, REASONS } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go, href } from '../nav.mjs';
import { screen } from './common.mjs';
import { SYSTEM_LAYOUT, sizeOf, showOf, kpiLabel } from '../dashboard-core.mjs';
import { setSmsPreset } from '../sms-preset.mjs';

const pct = t => (t?.ratio == null ? '—' : `${Math.round(t.ratio * 100)}%`);

export function render() {
  return screen('לוח בקרה', async () => {
    const d = await load('/api/dashboard');
    const P = d.personal ?? { layout: SYSTEM_LAYOUT, widgets: {}, source: 'system' };
    const W = P.widgets ?? {};
    const customize = () => import('../dashboard-edit.mjs').then(m => m.openDashboardEditor({ personal: P, onSaved: () => ctx.softReload?.() }));
    const customizeBtn = variant => button('התאמה אישית', customize, { variant, iconName: 'sliders', title: 'בחירת המשבצות והרשימות בלוח, הסדר והפרמטרים שלהן' });
    const groupName = id => P.groups?.find(g => g.id === id)?.name ?? id;

    const hero = () => {
      return el('section', { class: 'hero' },
        el('div', { style: { flex: 1, minWidth: 'min(240px, 100%)' } }, el('div', { class: 'eyebrow' }, hebrewDate(d.today, { weekday: true })),
          el('h1', { class: 'page-title', tabindex: '-1', style: { color: '#fff' } }, `שלום, ${ctx.me.name}`),
          el('p', { class: 'hero-sub' }, `${d.studentCount} תלמידים פעילים`)),
        el('div', { class: 'page-actions' },
          ctx.can('attendance.mark') ? button('למסך הרישום', () => go('/register'), { variant: 'secondary', iconName: 'checkCircle' }) : null,
          ctx.can('messages.send') ? button('שליחת הודעה', () => go('/sms', { tab: 'send' }), { variant: 'secondary', iconName: 'send' }) : null,
          customizeBtn('secondary')));
    };

    const current = w => {
      const progress = w.groups ? d.progress.filter(g => w.groups.includes(g.id)) : d.progress;
      return d.current ? card(w.title ?? (d.current.open ? `הסדר הנוכחי: ${d.current.name}` : `הסדר הבא: ${d.current.name}`),
        el('div', { style: { display: 'grid', gap: '12px' } },
          el('p', { class: 'muted', style: { margin: 0 } }, `${timeHM(d.current.startsAt)}–${timeHM(d.current.endsAt)} · הרישום ${d.current.open ? `פתוח עד ${timeHM(d.current.closesAt)}` : `ייפתח ב־${timeHM(d.current.startsAt)}`}`),
          progress.length ? el('ul', { style: { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '10px' } }, progress.map(g => {
            const ratio = Math.min(1, g.marked / Math.max(1, g.required));
            return el('li', { style: { display: 'grid', gap: '4px' } },
              el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } }, el('strong', {}, g.name),
                el('span', { class: `pill ${g.held ? 'pill-present' : 'pill-none'}` }, g.held ? 'התקיים רישום' : 'טרם הגיע לסף')),
              el('div', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(g.required), 'aria-valuenow': String(Math.min(g.marked, g.required)),
                'aria-label': `${g.name}: נרשמו ${g.marked} מתוך סף ${g.required}`, style: { height: '10px', borderRadius: '6px', background: 'var(--soft)', overflow: 'hidden' } },
              el('div', { style: { width: `${ratio * 100}%`, height: '100%', background: g.held ? 'var(--present)' : 'var(--gold)' } })),
              el('small', { class: 'muted' }, `נרשמו ${g.marked} מתוך ${g.members} · סף: ${g.required}`));
          })) : el('p', { class: 'muted' }, 'אין קבוצות להצגה.')),
        { actions: ctx.can('attendance.mark') ? button('לרישום', () => go('/register'), { variant: 'primary', size: 'sm' }) : null })
        : card(w.title ?? 'הסדר הנוכחי', emptyState('calendar', 'אין עוד סדרים היום', null));
    };

    // כל משבצת היא קישור לטבלת הנוכחות של אותה תקופה
    const kpi = w => {
      const fixed = { today: d.kpis.today, week: d.kpis.week }[w.period] ?? (w.period === 'days' && (w.days ?? 30) === 30 ? d.kpis.month : null);
      const t = W[w.id] ?? (!w.groups && !w.sederIds ? fixed : null) ?? { ratio: null, denominator: 0 };
      const { label, note } = kpiLabel(w);
      const group = w.groups?.length === 1 ? w.groups[0] : null;
      const link = !w.groups && w.period === 'week' ? href('/attendance', { preset: 'week' }) : href('/attendance', { from: t.from ?? (w.period === 'today' ? d.today : addDays(d.today, -29)), to: t.to ?? d.today, group });
      const sub = [note, w.groups ? w.groups.map(groupName).join(', ') : null].filter(Boolean).join(' · ');
      return el('a', { class: 'card stat-link', href: link, title: 'פתיחת טבלת הנוכחות של התקופה הזו' }, el('div', { class: 'card-body stat' },
        el('span', { class: 'stat-label' }, icon('table', { size: 16 }), label),
        el('span', { class: 'stat-value num', style: { color: t.ratio == null ? 'var(--faint)' : 'var(--ink)' } }, pct(t)),
        el('span', { class: 'stat-note' }, t.denominator ? sub : 'אין עדיין רישום')));
    };

    // תלמידים כרשימה של תמונות ושמות (כמו "לא נכחו באף סדר")
    const studentGrid = (list, extra = s => s.group ?? '') => el('ul', { class: 'absent-grid' }, list.map(s => el('li', {}, el('a', { href: href(`/student/${encodeURIComponent(s.id)}/attendance`), class: 'absent-item' },
      avatar(s, { size: 34 }), el('span', { class: 'absent-name' }, el('strong', {}, s.name), el('small', { class: 'muted' }, extra(s)))))));
    // "הודעה להם" gets the very list its card shows (the same array that was drawn), so a card that redraws its list
    // (another group chosen) draws this button again with it. Nothing to show: no button.
    const messageThem = list => (ctx.can('messages.send') && list.length ? button('הודעה להם', () => go('/sms', { tab: 'send', students: list.map(s => s.id) }), { size: 'sm', iconName: 'message' }) : null);
    // A list by a filter (a list tile, a rule under "דורש טיפול") carries the names of up to 200 students (src/dashboard.mjs).
    // When it has more, "הודעה להם" hands the filter itself to the messages screen, which finds all of them and shows them
    // before sending, instead of quietly sending to the first 200.
    const messageFor = ({ students = [], count = students.length, filter = null }) => (count > students.length && filter
      ? (ctx.can('messages.send') ? button('הודעה להם', () => go('/sms', { tab: 'send', preset: setSmsPreset({ studentIds: [], filter, source: 'dashboard' }) }), { size: 'sm', iconName: 'message' }) : null)
      : messageThem(students));
    const studentsDialog = (title, list, { count = list.length, filter = null } = {}) => {
      const dlg = dialog({ title, size: 'lg', body: list.length ? el('div', {},
        count > list.length ? el('p', { class: 'muted', style: { margin: '0 0 10px' } }, `מוצגים כאן ${list.length} הראשונים מתוך ${count}.${filter && ctx.can('messages.send') ? ' "הודעה להם" פותחת את מסך ההודעות עם הסינון של הרשימה, ושם מוצגים כולם לפני השליחה.' : ''}`) : null,
        studentGrid(list)) : emptyState('checkCircle', 'אין כרגע תלמידים שמתאימים', null),
        actions: [messageFor({ students: list, count, filter }), button('סגירה', () => dlg.close(), { variant: 'quiet' })].filter(Boolean) });
    };

    // ברירת המחדל של לוח הבקרה: מי לא נכח באף סדר ביום האחרון, ולא היה לו אישור באף סדר
    const absent = w => {
      const ab = d.absentAllDay;
      if (!ab) return null;
      const base = (ab.students ?? []).filter(s => !w.groups || w.groups.includes(s.groupId));
      let group = loadPref('dashAbsentGroup', '');
      const absentHost = el('div', {});
      const groupsIn = [...new Map(base.filter(s => s.groupId).map(s => [s.groupId, s.group])).entries()];
      if (!groupsIn.some(g => g[0] === group)) group = '';
      const dayLink = el('a', { class: 'btn btn-quiet btn-sm', href: href('/attendance', { from: ab.date, to: ab.date }) }, 'לטבלת היום הזה');
      const actionsHost = el('div', { class: 'card-actions' });
      // one list per drawing: the students shown and "הודעה להם" come from it together, on every switch of group
      const drawAbsent = () => {
        const list = base.filter(s => !group || s.groupId === group);
        actionsHost.replaceChildren(...[messageThem(list), dayLink].filter(Boolean));
        absentHost.replaceChildren(...[
          groupsIn.length > 1 ? el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצה', style: { marginBottom: '10px' } }, [['', `כל הקבוצות (${base.length})`], ...groupsIn.map(([id, name]) => [id, `${name} (${base.filter(s => s.groupId === id).length})`])].map(([id, name]) =>
            el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(group === id), onclick: () => { group = id; savePref('dashAbsentGroup', id); drawAbsent(); } }, name))) : null,
          list.length ? studentGrid(list, s => `${s.group ?? ''}${s.sedarim > 1 ? ` · ${s.sedarim} סדרים` : ''}`)
            : (ab?.sedarim && ab?.held !== false ? emptyState('checkCircle', 'כולם נכחו לפחות בסדר אחד, או שהיה להם אישור', null) : emptyState('calendar', 'ביום הזה לא התקיים רישום שנספר', 'אף סדר לא הגיע לסף, או שלא נרשמה נוכחות.'))].filter(Boolean));
      };
      drawAbsent();
      const node = card(w.title ?? `לא נכחו באף סדר: ${ab.date === d.today ? 'היום, ' : ab.date === addDays(d.today, -1) ? 'אתמול, ' : ''}${hebrewDate(ab.date, { weekday: true })}`, absentHost, { actions: [] });
      node.querySelector('.card-actions').replaceWith(actionsHost);
      return node;
    };

    const attention = w => {
      const a = d.attention;
      const show = showOf(w);
      const data = W[w.id] ?? {};
      const items = [];
      if (show.faults && a.faults) items.push(el('li', {}, el('a', { href: href('/admin/logs', { type: 'faults' }), class: 'nav-link' }, icon('alert'), el('span', {}, `${a.faults} תקלות ביומיים האחרונים (הוכרעו אוטומטית; לידיעה)`))));
      if (show.approvals && a.approvalsToday) items.push(el('li', {}, el('a', { href: href('/approvals'), class: 'nav-link' }, icon('file'), el('span', {}, `${a.approvalsToday} תלמידים באישור היום`))));
      for (const r of (show.returned && ctx.feature('returned_hint') ? d.returned ?? [] : [])) items.push(el('li', {}, el('a', { href: href(`/student/${encodeURIComponent(r.id)}/status`), class: 'nav-link' }, icon('user'),
        el('span', {}, `${r.name}: מושהה, ונרשם ${r.count === 1 ? 'פעם אחת' : `${r.count} פעמים`} בשבוע האחרון. אולי חזר?`))));
      if (show.notHeld) {
        const bySeder = new Map();
        for (const n of a.notHeld) { if (!bySeder.has(n.seder)) bySeder.set(n.seder, []); bySeder.get(n.seder).push(n.group); }
        for (const [seder, groups] of bySeder) items.push(el('li', {}, el('span', { class: 'nav-link' }, icon('clock'), el('span', {}, `${seder} הסתיים בלי רישום: ${groups.join(', ')}`))));
      }
      if (show.streaks && data.streaks?.length) items.push(el('li', {}, el('button', { type: 'button', class: 'nav-link link-row', onclick: () => studentsDialog(`רצף של ${w.streakMin ?? 3} חיסורים ומעלה`, data.streaks.map(s => ({ ...s, group: `${s.group ?? ''} · ${s.count} ברצף` }))) },
        icon('alert'), el('span', {}, `${data.streaks.length} תלמידים עם רצף של ${w.streakMin ?? 3} חיסורים ומעלה`))));
      for (const r of data.rules ?? []) {
        if (r.error) { items.push(el('li', {}, el('span', { class: 'nav-link muted' }, icon('filter'), el('span', {}, `${r.title}: ${r.error}`)))); continue; }
        if (!r.count) continue;
        items.push(el('li', {}, el('button', { type: 'button', class: 'nav-link link-row', onclick: () => studentsDialog(r.title, r.students, { count: r.count, filter: w.rules?.find(x => x.id === r.id)?.filter }) }, icon('filter'),
          el('span', {}, `${r.title}: ${r.count} תלמידים`), el('small', { class: 'muted rule-names' }, r.students.slice(0, 4).map(s => s.name).join(', ') + (r.count > 4 ? '…' : '')))));
      }
      return card(w.title ?? 'דורש טיפול', items.length ? el('div', {}, el('ul', { style: { listStyle: 'none', margin: 0, padding: 0 } }, items))
        : emptyState('checkCircle', 'אין כרגע דברים פתוחים', 'כל הכבוד.'));
    };

    const list = w => {
      const data = W[w.id] ?? {};
      if (data.error) return card(w.title ?? 'רשימה', el('p', { class: 'field-error' }, data.error));
      const shown = (data.students ?? []).slice(0, w.limit ?? 24);
      return card(`${w.title ?? 'רשימה'}${data.count != null ? ` (${data.count})` : ''}`, shown.length ? el('div', {}, studentGrid(shown),
        data.count > shown.length ? el('p', { style: { margin: '10px 0 0' } }, el('button', { type: 'button', class: 'link-btn', onclick: () => studentsDialog(w.title ?? 'רשימה', data.students, { count: data.count, filter: w.filter }) }, `הצגת כל ${data.count}`)) : null)
        : emptyState('checkCircle', 'אין כרגע תלמידים שמתאימים', null), { actions: messageFor({ students: data.students ?? [], count: data.count, filter: w.filter }) });
    };

    const approvals = w => {
      const data = W[w.id] ?? { students: [] };
      return card(`${w.title ?? 'באישור היום'} (${data.count ?? 0})`, data.students?.length ? studentGrid(data.students, s => `${REASONS[s.reason] ?? ''}${s.endsOn && s.endsOn !== d.today ? ` · עד ${hebrewDate(s.endsOn, { style: 'short' })}` : ' · עד היום'}`)
        : emptyState('checkCircle', 'אין היום תלמידים באישור', null), { actions: el('a', { class: 'btn btn-quiet btn-sm', href: href('/approvals') }, 'לכל האישורים') });
    };

    const mine = w => {
      const host = el('div', {}, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
      const fill = async () => {
        const m = await import('../reminders.mjs');
        const r = await load(`/api/reminders?from=${d.today}&to=${addDays(d.today, w.days ?? 1)}`).catch(() => ({ items: [] }));
        const items = r.items.filter(x => x.status === 'open' || x.status === 'doing');
        host.replaceChildren(items.length ? el('ul', { class: 'rm-list' }, items.slice(0, 12).map(x => m.alertRow(x, fill)))
          : emptyState('checkCircle', 'אין תזכורות או משימות פתוחות לימים האלה', null));
      };
      fill();
      return card(w.title ?? 'התזכורות והמשימות שלי', host, { actions: [button('חדשה', () => ctx.openReminder?.(null, { onSaved: fill }), { size: 'sm', iconName: 'plus' }),
        el('a', { class: 'btn btn-quiet btn-sm', href: href('/calendar') }, 'ליומן')] });
    };

    const tracking = w => ctx.trackingTile?.(w) ?? null;      // round 10: public/tracking.mjs
    const RENDER = { hero, kpi, absent, current, attention, list, approvals, mine, tracking };
    const parts = [];
    for (const w of P.layout.widgets) {
      let node = null;
      try { node = RENDER[w.type]?.(w) ?? null; } catch (error) { console.error('widget', w.type, error); }
      if (node) { node.classList?.add('dash-widget'); parts.push({ size: sizeOf(w), node }); }   // round 15: a long tile scrolls inside itself (app.css)
    }
    // משבצות צמודות באותו רוחב יושבות בשורה אחת (שלוש בשורה, או שתיים), כמו שהיה
    const out = [];
    for (let i = 0; i < parts.length;) {
      const size = parts[i].size;
      if (size === 'full') { out.push(parts[i].node); i++; continue; }
      const row = [];
      while (i < parts.length && parts[i].size === size) row.push(parts[i++].node);
      out.push(el('div', { class: size === 'third' ? 'grid-3' : 'grid-2' }, row));
    }
    const hasHero = P.layout.widgets.some(w => w.type === 'hero');
    return el('div', { class: 'page' },
      hasHero ? null : el('header', { class: 'page-head' }, el('h1', { class: 'page-title', tabindex: '-1' }, 'לוח בקרה'), el('div', { class: 'page-actions' }, customizeBtn('secondary'))),
      out.length ? out : el('div', { class: 'card' }, emptyState('layout', 'הלוח ריק', 'אפשר להוסיף משבצות ורשימות ב"התאמה אישית".', customizeBtn('primary'))));
  });
}
