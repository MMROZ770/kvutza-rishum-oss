// "הרישומים והשכר שלי" (סבב 16, לבקשת המשתמש): רושם רואה את הרישומים שרשם ואת השכר שלו בחודש העברי, ובחיצים את החודשים
// הקודמים. סדר בלי הצהרה (כשהיא חובה) מוצג בנפרד, כדי שיוכל לבקש מהמשגיח לאשר אותו. השכר מוצג רק אחרי שנקבע תעריף.
import { el, load, button, emptyState, pageHeader, hebrewDate, todayIso, hebrewMonth } from '../ui.mjs';
import { screen } from './common.mjs';
import { go, param } from '../nav.mjs';

const money = (pay, n) => `${pay.currency}${Number(n).toLocaleString('he-IL', { maximumFractionDigits: 2 })}`;

export function render() {
  return screen('הרישומים והשכר שלי', async () => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(param('month') ?? '') ? param('month') : todayIso();
    const month = hebrewMonth(day);
    const [from, to] = [month.days[0], month.days.at(-1)];
    const data = await load(`/api/registrars/mine?from=${from}&to=${to}`);
    const thisMonth = hebrewMonth(todayIso()).days[0] === from;
    const head = el('div', { class: 'toolbar' },
      button('', () => go('/my-registrations', { month: month.prev }), { iconName: 'chevronRight', ariaLabel: 'החודש הקודם', title: 'החודש הקודם', variant: 'quiet' }),
      el('strong', { style: { fontSize: '1.15rem' } }, `חודש ${month.title}`),
      thisMonth ? null : button('', () => go('/my-registrations', { month: month.next }), { iconName: 'chevronLeft', ariaLabel: 'החודש הבא', title: 'החודש הבא', variant: 'quiet' }),
      el('span', { class: 'muted' }, `${hebrewDate(from, { style: 'short' })} עד ${hebrewDate(to, { style: 'short' })}${thisMonth ? ' (החודש הנוכחי, עד היום)' : ''}`),
      thisMonth ? null : button('לחודש הנוכחי', () => go('/my-registrations', {}), { variant: 'quiet', size: 'sm' }));
    const t = data.total;
    const stat = (label, value, note) => el('div', { class: 'card' }, el('div', { class: 'card-body stat' },
      el('span', { class: 'stat-label' }, label), el('span', { class: 'stat-value num' }, value), note ? el('span', { class: 'stat-note' }, note) : null));
    const stats = el('div', { class: 'stats-row' },
      stat('סדרים שנספרו', String(t.sedarim)), stat('רישומים שנספרו', String(t.marks)),
      data.pay ? stat('השכר לחודש', money(data.pay, t.pay), `${money(data.pay, data.pay.rate)} ל${data.pay.unit === 'mark' ? 'רישום' : 'סדר'}`)
        : stat('השכר לחודש', '—', 'יוצג אחרי שהמשגיח או המנהל יקבע תעריף'));
    const unsigned = data.rows.filter(r => r.uncountedMarks ?? !r.counted);
    // round 23: a seder and group counts once, for one registrar: his marks counted and the seder did not (the manager's wording:
    // nothing about another registrar)
    const counted = r => { const s = r.waived ? 'אושר בדיעבד' : r.signed ? 'נחתמה' : 'נספר'; return r.credited === false ? `${s} · לא נספר כסדר` : s; };
    const table = list => el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['תאריך', 'סדר', 'רישומים', 'הצהרה'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, list.map(r => el('tr', {}, el('td', {}, hebrewDate(r.date, { style: 'short', weekday: true })), el('td', {}, r.seder),
        el('td', { class: 'num' }, String(r.marks)), el('td', {}, r.counted ? counted(r) : r.partly ? el('span', { class: 'pill pill-absent' }, 'חלקית') : el('span', { class: 'pill pill-absent' }, 'חסרה')))))));
    return el('div', { class: 'page' }, pageHeader('הרישומים והשכר שלי', { subtitle: 'כמה רשמת בכל חודש עברי, והשכר לפי התעריף שנקבע.' }),
      el('div', { style: { display: 'grid', gap: '16px' } }, head, stats,
        unsigned.length ? el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
          el('h2', { style: { margin: 0, fontSize: '1.05rem' } }, `סדרים בלי הצהרה: ${unsigned.length} (${t.unsignedMarks} רישומים)`),
          el('p', { class: 'notice notice-warn', style: { margin: 0 } }, 'הסדרים האלה לא נספרים לשכר, כי אף רושם לא חתם "סיימתי לרשום" על הקבוצה, והם לא אושרו בדיעבד.',
            data.pay && t.unsignedPay ? ` אם יאושרו, יתווספו ${money(data.pay, t.unsignedPay)}.` : '', ' אפשר לבקש מהמשגיח לאשר אותם ידנית.'),
          table(unsigned))) : null,
        el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
          el('h2', { style: { margin: 0, fontSize: '1.05rem' } }, 'כל הרישומים שלי בחודש'),
          data.rows.length ? table(data.rows) : emptyState('calendar', 'אין רישומים בחודש הזה', null)))));
  });
}
