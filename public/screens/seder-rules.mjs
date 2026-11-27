// round 23: the seder time rules on the settings screen (ניהול ← סדרים ולוח שנה), next to the weekly table
// (docs/decisions.md, "זמני הסדרים: כללים"). The list in its order, a new rule, change, delete and order, and "השבוע הקרוב לפי
// הכללים": each day's real times of every seder, with what a rule changed marked. Whoever may not change the settings sees the
// list and the week to read only: no button, no open field, no window (docs/decisions.md, "מה מוצג למשתמש"). The routes are
// src/seder-rules.mjs, the same ones the assistant and MCP use. Each window has its own address: ?rule=new / ?rule=<id>.
import { el, api, icon, button, field, input, select, dialog, toast, confirmDialog, hebrewDatePicker } from '../ui.mjs';
import { setParams, param } from '../nav.mjs';
import { DAY_WORDS, ruleWhenText, ruleChangeText } from '../seder-rules-text.mjs';

const DAY_SHORT = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'מוצ״ש'];

/** the card: loads its own data, and draws itself again after every change */
export async function sederRulesCard() {
  const host = el('section', { class: 'card sr-card', id: 'seder-rules', 'aria-labelledby': 'sr-title' });
  let data = await api('GET', '/api/settings/seder-rules');
  const reload = async () => { data = await api('GET', '/api/settings/seder-rules'); draw(); };
  const ruleOf = id => data.rules.find(r => r.id === id);

  function draw() {
    const canEdit = data.canEdit === true;
    const last = data.rules.length - 1;
    const list = data.rules.length
      ? el('ol', { class: 'sr-list' }, data.rules.map((r, i) => el('li', { class: `sr-rule${r.isActive ? '' : ' sr-off'}` },
        el('span', { class: 'sr-num', 'aria-hidden': 'true' }, String(i + 1)),
        el('div', { class: 'sr-rule-main' },
          el('div', { class: 'sr-rule-title' }, el('strong', {}, r.sederName), el('span', {}, r.change), r.isActive ? null : el('span', { class: 'pill pill-none' }, 'כבוי')),
          el('div', { class: 'sr-rule-when' }, r.when),
          r.note ? el('div', { class: 'sr-rule-note' }, r.note) : null),
        canEdit ? el('div', { class: 'sr-rule-actions' },
          el('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: 'למעלה ברשימה', 'aria-label': `למעלה: ${r.text}`, disabled: i === 0, onclick: () => move(i, -1) }, icon('chevronDown', { size: 18, className: 'flip' })),
          el('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: 'למטה ברשימה', 'aria-label': `למטה: ${r.text}`, disabled: i === last, onclick: () => move(i, 1) }, icon('chevronDown', { size: 18 })),
          el('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: 'עריכה', 'aria-label': `עריכת הכלל: ${r.text}`, onclick: () => openEditor(r) }, icon('edit', { size: 18 })),
          el('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: 'מחיקה', 'aria-label': `מחיקת הכלל: ${r.text}`, onclick: () => remove(r) }, icon('trash', { size: 18 }))) : null)))
      : el('p', { class: 'sr-empty' }, 'אין כללים. הזמנים לפי הטבלה השבועית.');
    host.replaceChildren(
      el('header', { class: 'card-head' }, el('h2', { id: 'sr-title' }, 'כללים לזמני הסדרים'),
        canEdit ? el('div', { class: 'card-actions' }, button('כלל חדש', () => openEditor(null), { iconName: 'plus', size: 'sm' })) : null),
      el('div', { class: 'card-body sr-body' },
        el('p', { class: 'muted', style: { margin: 0 } }, 'כלל משנה לסדר אחד את שעת ההתחלה או הסיום בימים מסוימים, והטבלה נשארת כמו שהיא. כל התנאים שנבחרו צריכים להתקיים. כלל לא יוצר סדר: הוא חל רק ביום שהסדר מתקיים בו. כשכמה כללים חלים על אותו סדר, לכל שעה קובע הכלל הנמוך ביותר ברשימה. הזמנים חלים מיד בכל המערכת: הרישום והטאבלטים, איחור, לוח הבקרה, הדוחות, האזור האישי והבוט.'),
        list, week()));
  }

  /** "השבוע הקרוב לפי הכללים": a line for each day, each seder with its real times; a time a rule changed is marked */
  function week() {
    const time = (value, ruleId, base) => (ruleId == null ? value
      : el('mark', { class: 'sr-changed', title: `לפי הכלל: ${ruleOf(ruleId)?.text ?? ''}. בטבלה: ${base}` }, value));
    const slot = x => {
      const notes = [x.startRule != null ? `התחלה בטבלה ${x.baseStartsAt}` : null, x.endRule != null ? `סיום בטבלה ${x.baseEndsAt}` : null,
        x.dayOverride ? 'שינוי ליום הזה' : null, x.cancelled ? 'בוטל' : null].filter(Boolean);
      return el('span', { class: `sr-slot${x.startRule != null || x.endRule != null ? ' sr-slot-changed' : ''}${x.cancelled ? ' sr-slot-cancelled' : ''}` },
        el('span', { class: 'sr-slot-name' }, x.name), ' ',
        el('span', { class: 'sr-slot-time' }, time(x.startsAt, x.startRule, x.baseStartsAt), '–', time(x.endsAt, x.endRule, x.baseEndsAt)),
        notes.length ? el('span', { class: 'sr-slot-note' }, ` (${notes.join(', ')})`) : null);
    };
    return el('div', { class: 'sr-week' },
      el('h3', { class: 'sr-week-title' }, 'השבוע הקרוב לפי הכללים'),
      el('p', { class: 'muted', style: { margin: 0, fontSize: '.88rem' } }, 'הזמנים בפועל של כל סדר. שעה שכלל שינה מסומנת, ולידה השעה שבטבלה.'),
      el('ul', { class: 'sr-days' }, data.week.days.map(d => el('li', { class: `sr-day${d.date === data.today ? ' sr-today' : ''}` },
        el('div', { class: 'sr-day-head' }, el('strong', {}, d.hebrew),
          d.date === data.today ? el('span', { class: 'pill pill-present' }, 'היום') : null,
          d.roshChodesh ? el('span', { class: 'pill pill-approved' }, 'ראש חודש') : null),
        d.sedarim.length ? el('div', { class: 'sr-slots' }, d.sedarim.map(slot)) : el('span', { class: 'muted' }, 'אין סדרים')))));
  }

  /** up or down in the list: drawn at once, then saved (on an error the list comes back from the server) */
  async function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= data.rules.length) return;
    const rules = [...data.rules];
    [rules[i], rules[j]] = [rules[j], rules[i]];
    data = { ...data, rules };
    draw();
    host.querySelectorAll('.sr-rule')[j]?.querySelector(`[aria-label^="${dir < 0 ? 'למעלה' : 'למטה'}"]:not([disabled])`)?.focus();
    try { await api('POST', '/api/settings/seder-rules/order', { ids: rules.map(r => r.id) }); await reload(); toast('הסדר נשמר'); }
    catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); await reload().catch(() => {}); }
  }

  async function remove(r) {
    if (!(await confirmDialog({ title: 'מחיקת כלל', message: `למחוק את הכלל "${r.text}"? הזמנים יחזרו לטבלה השבועית (או לכללים האחרים).`, confirmLabel: 'מחיקה', danger: true }))) return;
    try { await api('POST', '/api/settings/seder-rules/delete', { id: r.id }); toast('הכלל נמחק'); await reload(); }
    catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
  }

  /** a new rule (rule = null) or a change to one */
  function openEditor(rule) {
    setParams({ rule: rule ? rule.id : 'new' }, { push: true });
    const sedarim = data.sedarim.filter(s => s.isActive || s.id === rule?.sederId);
    const seder = select(sedarim.map(s => [s.id, s.name]), { value: rule?.sederId ?? sedarim[0]?.id ?? '' });
    const weekly = el('p', { class: 'field-hint', style: { margin: 0 } });
    const days = DAY_WORDS.map((_, i) => el('input', { type: 'checkbox', checked: !!rule?.weekdays?.includes(i) }));
    const rc = el('input', { type: 'checkbox', checked: !!rule?.roshChodesh });
    const rcText = el('span', {});
    const from = hebrewDatePicker({ label: 'מתאריך', value: rule?.fromDate ?? null, allowEmpty: true, onChange: () => sync() });
    const until = hebrewDatePicker({ label: 'עד תאריך', value: rule?.untilDate ?? null, allowEmpty: true, onChange: () => sync() });
    const season = select([['all', 'כל השנה'], ['winter', 'רק בשעון חורף'], ['summer', 'רק בשעון קיץ']], { value: rule?.season ?? 'all' });
    const starts = input({ type: 'time', value: rule?.startsAt ?? '' });
    const ends = input({ type: 'time', value: rule?.endsAt ?? '' });
    const active = el('input', { type: 'checkbox', checked: rule ? rule.isActive : true });
    const note = input({ maxlength: 300, value: rule?.note ?? '', placeholder: 'למשל: בימי קריאת התורה' });
    const summary = el('p', { class: 'sr-summary', role: 'status' });
    const error = el('p', { class: 'field-error sr-error', role: 'alert', hidden: true });
    const chosen = () => days.map((c, i) => (c.checked ? i : null)).filter(i => i != null);
    function sync() {
      const s = sedarim.find(x => x.id === seder.value);
      // each day's hours in one piece (on a phone the line breaks between days, not inside one)
      weekly.replaceChildren('בטבלה השבועית: ', ...(s?.weekly?.length
        ? s.weekly.flatMap((w, i) => [i ? ' · ' : '', el('span', { class: 'sr-nowrap' }, `${DAY_SHORT[w.weekday]} ${w.startsAt}–${w.endsAt}`)])
        : ['אין שעות בטבלה']));
      rcText.textContent = chosen().length ? 'וגם בראש חודש (א׳ בחודש, וגם ל׳ בחודש מלא)' : 'רק בראש חודש (א׳ בחודש, וגם ל׳ בחודש מלא)';
      const change = ruleChangeText({ startsAt: starts.value || null, endsAt: ends.value || null });
      summary.textContent = `${s?.name ?? ''}: ${change || 'עוד לא נבחרה שעה'}, ${ruleWhenText({ weekdays: chosen(), roshChodesh: rc.checked, fromDate: from.value, untilDate: until.value, season: season.value })}${active.checked ? '' : ' (כבוי)'}`;
    }
    for (const c of [seder, season, rc, active, ...days]) c.addEventListener('change', sync);
    for (const c of [starts, ends]) c.addEventListener('input', sync);
    const setAll = on => { for (const c of days) c.checked = on; sync(); };
    sync();
    const save = async () => {
      error.hidden = true;
      try {
        await api('POST', '/api/settings/seder-rules/save', { ...(rule ? { id: rule.id } : {}), sederId: seder.value, weekdays: chosen(), roshChodesh: rc.checked,
          fromDate: from.value || null, untilDate: until.value || null, season: season.value, startsAt: starts.value || null, endsAt: ends.value || null,
          isActive: active.checked, note: note.value });
        d.close();
        toast(rule ? 'הכלל נשמר' : 'הכלל נוסף');
        await reload();
      } catch (err) { error.textContent = err.message; error.hidden = false; error.scrollIntoView?.({ block: 'center' }); }
    };
    const d = dialog({ title: rule ? 'עריכת כלל' : 'כלל חדש', size: 'lg', onClose: () => setParams({ rule: null }),
      body: el('div', { class: 'sr-form' },
        field('סדר', seder), weekly,
        el('fieldset', { class: 'form-section sr-days-pick' }, el('legend', {}, 'באילו ימים'),
          el('div', { class: 'sr-daybox-row' }, days.map((c, i) => el('label', { class: 'check sr-daybox' }, c, DAY_WORDS[i]))),
          el('div', { class: 'toolbar' }, button('בחר הכל', () => setAll(true), { size: 'sm', variant: 'quiet' }), button('נקה בחירה', () => setAll(false), { size: 'sm', variant: 'quiet' })),
          el('label', { class: 'check' }, rc, rcText),
          el('p', { class: 'field-hint', style: { margin: 0 } }, 'בלי ימים ובלי ראש חודש: כל הימים.')),
        el('div', { class: 'form-grid' }, field('מתאריך (לא חובה)', from), field('עד תאריך (לא חובה)', until), field('עונה (לפי שעון ניו יורק)', season)),
        el('div', { class: 'form-grid' }, field('שעת התחלה חדשה', starts, { hint: 'ריק = לפי הטבלה' }), field('שעת סיום חדשה', ends, { hint: 'ריק = לפי הטבלה. צריך לפחות אחת משתי השעות.' })),
        el('label', { class: 'check' }, active, 'הכלל פעיל'),
        field('הערה (לא חובה)', note),
        error, summary),
      actions: [button(rule ? 'שמירה' : 'הוספה', save, { variant: 'primary', iconName: rule ? 'check' : 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }

  draw();
  // a window opened from its address (?rule=new / ?rule=<id>), only for whoever may change the rules
  const wanted = param('rule');
  if (wanted && data.canEdit) {
    const rule = wanted === 'new' ? null : ruleOf(Number(wanted));
    if (wanted === 'new' || rule) queueMicrotask(() => openEditor(rule)); else setParams({ rule: null });
  } else if (wanted) setParams({ rule: null });
  return host;
}
