// "התאמה אישית" של לוח הבקרה: אילו משבצות ורשימות, באיזה סדר, ועם אילו פרמטרים (תקופות, קבוצות, ספים)
// וכללים של "דורש טיפול" בסינון המתקדם (וגם / או). חזרה לברירת המחדל בלחיצה, ולמי שמורשה: קביעה כברירת מחדל לכולם.
import { el, api, icon, button, field, input, select, dialog, toast, confirmDialog } from './ui.mjs';
import { WIDGETS, SIZES, KPI_PERIODS, ATTENTION_ITEMS, ATTENTION_DEFAULT, SYSTEM_LAYOUT, normalizeLayout, sizeOf, widgetLabel } from './dashboard-core.mjs';
import { describeFilter } from './filter-core.mjs';
import { filterBuilder, filterLookups } from './filter-builder.mjs';

const clone = v => JSON.parse(JSON.stringify(v));
const newId = type => `${type}-${Math.random().toString(36).slice(2, 7)}`;

/** כלל של "דורש טיפול" או רשימה: שם וסינון מתקדם, בחלונית משלו */
async function ruleDialog({ title = '', filter = null, heading = 'כלל של "דורש טיפול"' }) {
  const lookups = await filterLookups();
  return new Promise(resolve => {
    let done = false;
    const name = input({ maxlength: 80, value: title, placeholder: 'למשל: נוכחות השבוע מתחת ל־60%' });
    const builder = filterBuilder({ value: filter ?? { op: 'and', rules: [{ field: 'attendance', cmp: 'lt', value: 60, period: { kind: 'week' } }] }, lookups });
    const err = el('p', { class: 'field-error', role: 'alert' });
    const d = dialog({ title: heading, size: 'lg', body: el('div', { style: { display: 'grid', gap: '12px' } }, field('שם', name, { required: true }), builder, err),
      actions: [button('אישור', () => {
        if (!builder.value) { err.textContent = 'צריך לבחור לפחות כלל אחד.'; return; }
        done = true; d.close(); resolve({ title: name.value.trim() || describeFilter(builder.value, lookups).slice(0, 80), filter: builder.value });
      }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })],
      onClose: () => { if (!done) resolve(null); } });
    name.focus();
  });
}

function groupChips(w, groups, onChange) {
  const chosen = new Set(w.groups ?? []);
  const host = el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצות' });
  const draw = () => host.replaceChildren(
    el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(!chosen.size), onclick: () => { chosen.clear(); delete w.groups; draw(); onChange(); } }, 'כל הקבוצות'),
    ...groups.map(g => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(chosen.has(g.id)), onclick: () => {
      if (chosen.has(g.id)) chosen.delete(g.id); else chosen.add(g.id);
      if (chosen.size) w.groups = [...chosen]; else delete w.groups;
      draw(); onChange();
    } }, g.name)));
  draw();
  return host;
}

/**
 * @param {{ personal: { layout, source, canSetDefault, groups }, onSaved: () => void }} opts
 */
export async function openDashboardEditor({ personal, onSaved }) {
  const info = personal.canSetDefault ? await api('GET', '/api/dashboard/layout').catch(() => null) : null;
  let layout = clone(personal.layout ?? SYSTEM_LAYOUT);
  const groups = personal.groups ?? [];
  let open = null;                                    // המשבצת שההגדרות שלה פתוחות
  const listHost = el('ol', { class: 'de-list' });
  const addSel = select([], { 'aria-label': 'משבצת להוספה' });

  function params(w) {
    const box = el('div', { class: 'de-params' });
    const redrawLabel = () => { box.closest('li')?.querySelector('.de-label')?.replaceChildren(widgetLabel(w)); };
    const parts = [];
    if (w.type !== 'hero') {
      parts.push(field('כותרת (לא חובה)', input({ maxlength: 80, value: w.title ?? '', placeholder: 'ברירת המחדל', oninput: e => { if (e.target.value.trim()) w.title = e.target.value; else delete w.title; redrawLabel(); } })));
    }
    parts.push(field('רוחב', select(SIZES, { value: sizeOf(w), onchange: e => { if (e.target.value === WIDGETS[w.type].size) delete w.size; else w.size = e.target.value; } })));
    if (w.type === 'kpi') {
      const days = input({ type: 'number', min: 1, max: 400, value: w.days ?? 30, 'aria-label': 'מספר הימים', style: { width: '90px' }, oninput: e => { w.days = Number(e.target.value); redrawLabel(); } });
      const daysField = field('כמה ימים', days);
      daysField.hidden = w.period !== 'days';
      parts.push(field('תקופה', select(KPI_PERIODS, { value: w.period ?? 'today', onchange: e => { w.period = e.target.value; daysField.hidden = w.period !== 'days'; if (w.period === 'days') w.days ??= 30; redrawLabel(); } })), daysField);
    }
    if (['kpi', 'absent', 'current', 'approvals'].includes(w.type) && groups.length > 1) parts.push(el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'קבוצות'), groupChips(w, groups, () => {})));
    if (w.type === 'mine') parts.push(field('כמה ימים קדימה', input({ type: 'number', min: 0, max: 30, value: w.days ?? 1, style: { width: '90px' }, oninput: e => { w.days = Number(e.target.value); } }), { hint: '0 = רק היום. משימות באיחור מופיעות תמיד.' }));
    if (w.type === 'list') {
      const summary = el('p', { class: 'muted', style: { margin: 0 } }, describeFilter(w.filter));
      parts.push(field('כמה להציג', input({ type: 'number', min: 3, max: 200, value: w.limit ?? 24, style: { width: '90px' }, oninput: e => { w.limit = Number(e.target.value); } })),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'אילו תלמידים'), summary,
          el('div', {}, button('עריכת הסינון', async () => { const r = await ruleDialog({ title: w.title ?? '', filter: w.filter, heading: 'רשימת תלמידים לפי סינון' }); if (r) { w.filter = r.filter; w.title = r.title; summary.textContent = describeFilter(w.filter); redrawLabel(); } }, { size: 'sm', iconName: 'filter' }))));
    }
    if (w.type === 'attention') {
      const show = { ...ATTENTION_DEFAULT, ...(w.show ?? {}) };
      const streakMin = input({ type: 'number', min: 2, max: 60, value: w.streakMin ?? 3, style: { width: '80px' }, 'aria-label': 'מספר החיסורים ברצף', oninput: e => { w.streakMin = Number(e.target.value); } });
      const items = el('div', { class: 'de-checks' }, ATTENTION_ITEMS.map(([k, label]) => el('label', { class: 'check' },
        el('input', { type: 'checkbox', checked: show[k], onchange: e => { show[k] = e.target.checked; const diff = Object.fromEntries(Object.entries(show).filter(([kk, v]) => v !== ATTENTION_DEFAULT[kk])); if (Object.keys(diff).length) w.show = diff; else delete w.show; } }),
        label, k === 'streaks' ? el('span', { class: 'inline-row', style: { alignItems: 'center' } }, 'של', streakMin, 'ומעלה') : null)));
      const rulesHost = el('ul', { class: 'de-rules' });
      const drawRules = () => rulesHost.replaceChildren(...(w.rules ?? []).map((r, i) => el('li', {},
        el('div', {}, el('strong', {}, r.title), el('small', { class: 'muted' }, describeFilter(r.filter))),
        el('div', { class: 'row-actions' },
          button('', async () => { const n = await ruleDialog(r); if (n) { Object.assign(r, n); drawRules(); } }, { size: 'sm', variant: 'quiet', iconName: 'edit', ariaLabel: `עריכת ${r.title}`, title: 'עריכה' }),
          button('', () => { w.rules.splice(i, 1); if (!w.rules.length) delete w.rules; drawRules(); }, { size: 'sm', variant: 'quiet', iconName: 'trash', ariaLabel: `הסרת ${r.title}`, title: 'הסרה' })))));
      drawRules();
      parts.push(el('fieldset', { class: 'form-section' }, el('legend', {}, 'מה מופיע'), items),
        el('fieldset', { class: 'form-section' }, el('legend', {}, 'כללים שלי (סינון מתקדם)'),
          el('p', { class: 'field-hint', style: { marginTop: 0 } }, 'כל כלל מוסיף שורה: כמה תלמידים מתאימים עכשיו, ולחיצה מציגה אותם. אפשר לשלב "וגם" ו"או".'),
          rulesHost, button('כלל חדש', async () => { const r = await ruleDialog({}); if (r) { (w.rules ??= []).push({ id: newId('r'), ...r }); drawRules(); } }, { size: 'sm', iconName: 'plus' })));
    }
    box.replaceChildren(...parts);
    return box;
  }

  function drawList() {
    const ws = layout.widgets;
    listHost.replaceChildren(...ws.map((w, i) => el('li', { class: `de-item${open === w.id ? ' open' : ''}` },
      el('div', { class: 'de-row' },
        el('span', { class: 'de-label' }, widgetLabel(w)),
        el('span', { class: 'de-size muted' }, SIZES.find(s => s[0] === sizeOf(w))?.[1]),
        el('div', { class: 'row-actions' },
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `למעלה: ${widgetLabel(w)}`, title: 'למעלה', disabled: i === 0, onclick: () => { [ws[i - 1], ws[i]] = [ws[i], ws[i - 1]]; drawList(); } }, icon('chevronDown', { size: 18, className: 'flip' })),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `למטה: ${widgetLabel(w)}`, title: 'למטה', disabled: i === ws.length - 1, onclick: () => { [ws[i + 1], ws[i]] = [ws[i], ws[i + 1]]; drawList(); } }, icon('chevronDown', { size: 18 })),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הגדרות: ${widgetLabel(w)}`, title: 'הגדרות', 'aria-expanded': String(open === w.id), onclick: () => { open = open === w.id ? null : w.id; drawList(); } }, icon('sliders', { size: 18 })),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הסרה: ${widgetLabel(w)}`, title: 'הסרה מהלוח', onclick: () => { ws.splice(i, 1); drawList(); } }, icon('x', { size: 18 })))),
      open === w.id ? params(w) : null)));
    const present = new Set(ws.map(w => w.type));
    addSel.replaceChildren(...Object.entries(WIDGETS).filter(([k, def]) => !def.single || !present.has(k)).map(([k, def]) => el('option', { value: k }, def.label)));
  }

  async function add() {
    const type = addSel.value;
    if (!type) return;
    const w = { id: newId(type), type };
    if (type === 'kpi') w.period = 'week';
    if (type === 'list') { const r = await ruleDialog({ heading: 'רשימת תלמידים לפי סינון' }); if (!r) return; w.filter = r.filter; w.title = r.title; }
    layout.widgets.push(w);
    open = w.id;
    drawList();
    listHost.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  const save = async body => {
    try { await api('POST', '/api/dashboard/layout', body); return true; } catch (e) { toast(e.message, { kind: 'error' }); return false; }
  };
  const sourceText = { user: 'הלוח הזה מותאם לך.', admin: 'מוצג הלוח שנקבע כברירת מחדל לכולם.', system: 'מוצג לוח ברירת המחדל של המערכת.' }[personal.source] ?? '';
  drawList();
  // ברירות מחדל: בתוך החלונית (ולא בשורת הכפתורים), כדי שבטלפון יישארו למטה רק "שמירה" ו"ביטול"
  const defaults = el('div', { class: 'de-defaults row-actions' },
    button('חזרה לברירת המחדל', async () => {
      if (!(await confirmDialog({ title: 'חזרה לברירת המחדל', message: 'הלוח יחזור להיות כמו של כולם. ההתאמות שלך יימחקו.', confirmLabel: 'חזרה לברירת המחדל' }))) return;
      if (await save({ reset: true })) { d.close(); toast('הלוח חזר לברירת המחדל'); onSaved?.(); }
    }, { variant: 'quiet', size: 'sm', iconName: 'undo' }),
    personal.canSetDefault ? button('קביעה כברירת מחדל לכולם', async () => {
      if (!(await confirmDialog({ title: 'ברירת מחדל לכולם', message: 'הלוח הזה יוצג לכל מי שלא התאים לעצמו לוח משלו.', confirmLabel: 'קביעה לכולם' }))) return;
      if (await save({ layout: normalizeLayout(layout), asDefault: true })) toast('נקבע כברירת מחדל לכל המשתמשים');
    }, { variant: 'quiet', size: 'sm', iconName: 'users' }) : null,
    personal.canSetDefault && info?.adminDefault ? button('ביטול ברירת המחדל לכולם', async () => {
      if (await save({ reset: true, asDefault: true })) { toast('ברירת המחדל לכולם בוטלה'); d.close(); onSaved?.(); }
    }, { variant: 'quiet', size: 'sm' }) : null);
  const d = dialog({ title: 'התאמה אישית של לוח הבקרה', size: 'lg', body: el('div', { class: 'de' },
    el('p', { class: 'muted', style: { margin: 0 } }, `${sourceText} השינויים נשמרים לחשבון שלך בלבד.`),
    listHost,
    el('div', { class: 'de-add inline-row' }, field('הוספת משבצת', addSel), button('הוספה', add, { iconName: 'plus' })),
    defaults),
  actions: [
    button('שמירה', async () => {
      const clean = normalizeLayout(layout);
      if (await save({ layout: clean })) { d.close(); toast('הלוח נשמר'); onSaved?.(); }
    }, { variant: 'primary', iconName: 'check' }),
    button('ביטול', () => d.close(), { variant: 'quiet' }),
  ] });
  return d;
}
