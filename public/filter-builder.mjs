// בורר הסינון המתקדם: קבוצות כללים עם "וגם" / "או", כללים עם "בין", ותקופות (גם כמה טווחים).
// משמש בכל מסך שמסנן תלמידים: הודעות, מסד תלמידים, טבלת הנוכחות, מכשירים חכמים, לוח הבקרה, תזכורות ואסיפות.
// המבנה עצמו והחישוב: public/filter-core.mjs (משותף לשרת), src/filters.mjs (החישוב בשרת).
import { el, icon, button, select, input, dialog, api, hebrewDatePicker, todayIso, addDays } from './ui.mjs';
import { FIELDS, FIELD, NUM_CMPS, CMP_LABEL, PERIODS, normalizeFilter, describeFilter, emptyFilter } from './filter-core.mjs';
import { ctx } from './ctx.mjs';
import { withRecent, rememberRecent } from './recent-values.mjs';

let lookupsPromise = null;
/** הרשימות לבורר (קבוצות, ישיבות, סדרים...). נטען פעם אחת. */
export function filterLookups() {
  lookupsPromise ??= api('GET', '/api/filters/lookups').catch(error => { lookupsPromise = null; throw error; });
  return lookupsPromise;
}

const clone = v => JSON.parse(JSON.stringify(v ?? emptyFilter()));
const newRule = (field = 'attendance') => ({ field, cmp: FIELD[field]?.kind === 'list' ? 'in' : FIELD[field]?.kind === 'bool' ? undefined : 'between', value: FIELD[field]?.kind === 'bool' ? true : '', value2: '', values: [], period: { kind: 'year' } });

/**
 * @param {{ value?: object, lookups: object, onChange?: (v: object) => void, counter?: boolean }} options
 * @returns {HTMLElement & { value: object }}
 */
export function filterBuilder({ value, lookups, onChange = () => {}, counter = true }) {
  let tree = clone(value);
  if (!Array.isArray(tree.rules)) tree = emptyFilter();
  const allowed = new Set(lookups.fields ?? FIELDS.map(f => f.key));
  const fields = FIELDS.filter(f => allowed.has(f.key));
  const host = el('div', { class: 'fb' });
  const count = el('p', { class: 'fb-count', 'aria-live': 'polite' });
  let timer = null;
  let seq = 0;

  const changed = () => {
    onChange(tree);
    if (!counter) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const f = normalizeFilter(tree);
      if (!f) { count.textContent = 'עוד לא נבחר אף כלל.'; return; }
      const my = ++seq;
      count.textContent = 'בודק כמה תלמידים מתאימים…';
      try {
        const r = await api('POST', '/api/filters/match', { filter: f });
        if (my === seq) count.textContent = `מתאימים עכשיו: ${r.count} תלמידים`;
      } catch (error) { if (my === seq) count.textContent = error.message; }
    }, 450);
  };

  function chips(list, chosen, onToggle) {
    return el('div', { class: 'chips fb-chips', role: 'group' }, list.map(x => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(chosen.includes(String(x.id))),
      onclick: e => { onToggle(String(x.id)); e.currentTarget.setAttribute('aria-pressed', String(chosen.includes(String(x.id)))); } }, x.name)));
  }

  function periodControls(rule) {
    const p = rule.period ?? (rule.period = { kind: 'year' });
    const wrap = el('div', { class: 'fb-period' });
    const draw = () => {
      const kind = select(PERIODS, { value: p.kind, 'aria-label': 'תקופה', onchange: e => { p.kind = e.target.value; if (p.kind === 'ranges' && !p.ranges?.length) p.ranges = [{ from: addDays(todayIso(), -6), to: todayIso() }]; draw(); changed(); } });
      const parts = [kind];
      if (p.kind === 'days') parts.push(input({ type: 'number', min: 1, max: 400, value: p.days ?? 7, 'aria-label': 'מספר הימים', style: { width: '80px' }, oninput: e => { p.days = Number(e.target.value); changed(); } }), el('span', {}, 'ימים'));
      if (p.kind === 'ranges') {
        (p.ranges ?? []).forEach((r, i) => {
          const from = hebrewDatePicker({ label: 'מתאריך', value: r.from, onChange: () => { r.from = from.value; changed(); } });
          const to = hebrewDatePicker({ label: 'עד תאריך', value: r.to, onChange: () => { r.to = to.value; changed(); } });
          parts.push(el('div', { class: 'fb-range' }, from, el('span', {}, 'עד'), to,
            p.ranges.length > 1 ? el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת הטווח', onclick: () => { p.ranges.splice(i, 1); draw(); changed(); } }, icon('x', { size: 16 })) : null));
        });
        parts.push(button('עוד טווח', () => { p.ranges.push({ from: addDays(todayIso(), -6), to: todayIso() }); draw(); changed(); }, { variant: 'quiet', iconName: 'plus', size: 'sm' }));
      }
      wrap.replaceChildren(...parts);
    };
    draw();
    return wrap;
  }

  function ruleRow(rule, parent, index) {
    const row = el('div', { class: 'fb-rule' });
    const draw = () => {
      const def = FIELD[rule.field] ?? fields[0];
      const fieldSel = select(fields.map(f => [f.key, f.label]), { value: def.key, 'aria-label': 'שדה', class: 'input fb-field',
        onchange: e => { Object.assign(rule, newRule(e.target.value), { field: e.target.value }); draw(); changed(); } });
      const parts = [fieldSel];
      if (def.kind === 'list') {
        const listOf = lookups[def.source] ?? [];
        parts.push(select([['in', 'אחת מאלה'], ['notIn', 'אף אחת מאלה']], { value: rule.cmp ?? 'in', 'aria-label': 'התאמה', style: { width: 'auto' }, onchange: e => { rule.cmp = e.target.value; changed(); } }));
        rule.values ??= [];
        parts.push(chips(listOf, rule.values, id => { const i = rule.values.indexOf(id); if (i >= 0) rule.values.splice(i, 1); else rule.values.push(id); changed(); }));
      } else if (def.kind === 'percent' || def.kind === 'number') {
        const unit = def.kind === 'percent' ? '%' : '';
        const two = rule.cmp === 'between' || rule.cmp === 'notBetween';
        parts.push(select(NUM_CMPS.map(c => [c, CMP_LABEL[c]]), { value: rule.cmp ?? 'between', 'aria-label': 'השוואה', style: { width: 'auto' }, onchange: e => { rule.cmp = e.target.value; draw(); changed(); } }));
        const max = def.kind === 'percent' || def.max ? 100 : 2000;
        parts.push(el('span', { class: 'fb-num' }, input({ type: 'number', min: 0, max, value: rule.value ?? '', 'aria-label': two ? 'מ־' : 'ערך', oninput: e => { rule.value = e.target.value; changed(); } }), unit));
        if (two) parts.push(el('span', {}, 'ל־'), el('span', { class: 'fb-num' }, input({ type: 'number', min: 0, max, value: rule.value2 ?? '', 'aria-label': 'עד', oninput: e => { rule.value2 = e.target.value; changed(); } }), unit));
        if (def.period) parts.push(periodControls(rule));
        if (def.sedarim && (lookups.buckets ?? []).length) {
          rule.sederIds ??= [];
          parts.push(el('div', { class: 'fb-sedarim' }, el('span', { class: 'muted' }, rule.sederIds.length ? 'בסדרים:' : 'בכל הסדרים, או רק:'),
            chips((lookups.buckets ?? []).map(b => ({ id: b.id, name: b.shortName ?? b.name })), rule.sederIds, id => { const i = rule.sederIds.indexOf(id); if (i >= 0) rule.sederIds.splice(i, 1); else rule.sederIds.push(id); changed(); })));
        }
      } else if (def.kind === 'bool') {
        parts.push(select([['true', 'כן'], ['false', 'לא']], { value: String(rule.value !== false), 'aria-label': 'ערך', style: { width: 'auto' }, onchange: e => { rule.value = e.target.value === 'true'; changed(); } }));
      } else if (def.kind === 'text') {
        parts.push(input({ value: rule.value ?? '', placeholder: 'למשל כהן', 'aria-label': 'טקסט', oninput: e => { rule.value = e.target.value; changed(); } }));
      }
      parts.push(el('button', { type: 'button', class: 'icon-btn fb-remove', 'aria-label': 'הסרת הכלל', title: 'הסרת הכלל', onclick: () => { parent.rules.splice(index, 1); render(); changed(); } }, icon('trash', { size: 18 })));
      row.replaceChildren(...parts);
    };
    draw();
    return row;
  }

  function groupBox(group, parent, index, depth) {
    group.op ??= 'and';
    const opSwitch = el('div', { class: 'segmented fb-op', role: 'group', 'aria-label': 'חיבור בין הכללים' },
      [['and', 'כל הכללים (וגם)'], ['or', 'אחד מהכללים לפחות (או)']].map(([k, t]) => el('button', { type: 'button', 'aria-pressed': String(group.op === k), onclick: () => { group.op = k; render(); changed(); } }, t)));
    const items = group.rules.map((r, i) => (Array.isArray(r.rules) ? groupBox(r, group, i, depth + 1) : ruleRow(r, group, i)));
    const joined = [];
    items.forEach((it, i) => { if (i) joined.push(el('div', { class: 'fb-join' }, group.op === 'or' ? 'או' : 'וגם')); joined.push(it); });
    return el('div', { class: `fb-group depth-${depth}` },
      el('div', { class: 'fb-group-head' }, group.rules.length > 1 ? opSwitch : el('span', { class: 'muted' }, depth ? 'קבוצת כללים' : 'כללי הסינון'),
        parent ? el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת הקבוצה', title: 'הסרת הקבוצה', onclick: () => { parent.rules.splice(index, 1); render(); changed(); } }, icon('x', { size: 18 })) : null),
      ...joined,
      el('div', { class: 'fb-add' },
        button('כלל', () => { group.rules.push(newRule()); render(); changed(); }, { variant: 'quiet', iconName: 'plus', size: 'sm' }),
        depth < 2 ? button('קבוצת כללים', () => { group.rules.push({ op: group.op === 'and' ? 'or' : 'and', rules: [newRule()] }); render(); changed(); }, { variant: 'quiet', iconName: 'plus', size: 'sm' }) : null));
  }

  // ===== תאר במילים (סבב 10): ה־AI הופך תיאור לכללים, שמוצגים כאן לבדיקה ולעריכה לפני ההחלה =====
  const words = ctx.can?.('ai.use') && ctx.feature?.('filter_text') !== false ? textBox() : null;
  function textBox() {
    const box = input({ type: 'text', maxlength: 600, class: 'input fb-text-input', placeholder: 'למשל: נוכחות מתחת ל־40% בחסידות בוקר בחודש שעבר, מישיבת כפר חב״ד', 'aria-label': 'תיאור במילים של התלמידים שמחפשים', enterkeyhint: 'search' });
    const note = el('p', { class: 'fb-text-note', 'aria-live': 'polite' });
    let previous = null;
    const go = button('הפוך לכללים', async () => {
      const text = box.value.trim();
      if (!text) { note.className = 'fb-text-note field-error'; note.textContent = 'כתבו במילים את מי מחפשים.'; box.focus(); return; }
      note.className = 'fb-text-note muted'; note.textContent = 'ה־AI הופך את התיאור לכללים…';
      try {
        const r = await api('POST', '/api/filters/from-text', { text });
        previous = clone(tree);
        tree = clone(r.filter);
        rememberRecent('filterText', text);
        render(); changed();
        note.className = 'fb-text-note fb-text-ok';
        note.replaceChildren(icon('sparkles', { size: 14 }), el('span', {}, `ה־AI הבין: ${r.text}. אפשר לתקן את הכללים למטה לפני ההחלה.`),
          el('button', { type: 'button', class: 'link-btn', onclick: () => { tree = previous ?? emptyFilter(); previous = null; render(); changed(); note.textContent = 'הכללים הקודמים הוחזרו.'; } }, 'ביטול'));
      } catch (error) { note.className = 'fb-text-note field-error'; note.textContent = error.message; }
    }, { variant: 'secondary', iconName: 'sparkles', size: 'sm', busyLabel: 'מבין…' });
    box.id = `fbt-${Math.random().toString(36).slice(2, 8)}`;
    const wrapped = withRecent(box, 'filterText');          // first: Enter on a suggestion picks it (and is not a submit)
    box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); go.click(); } });
    return el('div', { class: 'fb-text' }, el('label', { class: 'fb-text-label', for: box.id }, icon('sparkles', { size: 16 }), 'תאר במילים'),
      el('div', { class: 'fb-text-row' }, wrapped, go), note);
  }

  function render() { host.replaceChildren(...[words, groupBox(tree, null, 0, 0), counter ? count : ''].filter(Boolean)); }
  render();
  if (counter) changed();
  Object.defineProperty(host, 'value', { get: () => normalizeFilter(tree), set: v => { tree = clone(v); if (!Array.isArray(tree.rules)) tree = emptyFilter(); render(); changed(); } });
  return host;
}

/**
 * חלונית "סינון מתקדם". onApply(filter|null) נקרא בלחיצה על "החלה" (null = ניקוי).
 * hint: שורת הסבר מתחת לכותרת (למשל "הסינון חל על התלמידים בטבלה").
 */
export async function openFilterDialog({ title = 'סינון מתקדם', value = null, onApply, hint = '' }) {
  const lookups = await filterLookups();
  const builder = filterBuilder({ value: value ?? { op: 'and', rules: [newRule()] }, lookups });
  const d = dialog({
    title, size: 'lg',
    body: el('div', { class: 'fb-dialog' }, hint ? el('p', { class: 'muted', style: { marginTop: 0 } }, hint) : null, builder),
    actions: [
      button('החלה', () => { d.close(); onApply(builder.value); }, { variant: 'primary', iconName: 'filter' }),
      value ? button('ניקוי הסינון', () => { d.close(); onApply(null); }, { variant: 'quiet' }) : null,
      button('ביטול', () => d.close(), { variant: 'quiet' }),
    ].filter(Boolean),
  });
  return d;
}

/** שורת סיכום של סינון פעיל, עם עריכה וניקוי */
export function filterSummary(filter, lookups, { onEdit, onClear, count = null } = {}) {
  if (!normalizeFilter(filter)) return el('span');
  return el('div', { class: 'fb-summary', role: 'status' }, icon('filter', { size: 16 }),
    el('span', { class: 'fb-summary-text' }, describeFilter(filter, lookups ?? {}), count != null ? el('strong', {}, ` · ${count} תלמידים`) : null),
    onEdit ? el('button', { type: 'button', class: 'link-btn', onclick: onEdit }, 'עריכה') : null,
    onClear ? el('button', { type: 'button', class: 'link-btn', onclick: onClear }, 'ניקוי') : null);
}

/** מזהי התלמידים שמתאימים לסינון (null כשאין סינון) */
export async function matchFilter(filter) {
  const f = normalizeFilter(filter);
  if (!f) return null;
  const r = await api('POST', '/api/filters/match', { filter: f });
  return new Set(r.ids ?? []);
}
