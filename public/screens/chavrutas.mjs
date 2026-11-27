// חברותות: מי לומד עם מי בכל סדר. כל זוג נרשם פעם אחת ומופיע אצל שניהם; תלמיד יכול ללמוד עם כמה חברותות באותו סדר.
// שתי תצוגות: לפי תלמיד (שורה לכל תלמיד, עמודה לכל סדר, ואפשר לראות מי עוד בלי חברותא) וזוגות (שורה לכל זוג).
// הכל נשמר בכתובת (סדר, תצוגה, חיפוש, היסטוריה), עם הסינון המתקדם המשותף, תצוגות שמורות וייצוא כמו בשאר הטבלאות.
import { el, api, load, icon, button, input, select, dialog, toast, emptyState, avatar, hebrewDate, loadPref, savePref, nextId } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { setParams, param, href } from '../nav.mjs';
import { exportTable } from '../export.mjs';
import { openFilterDialog, filterSummary, matchFilter, filterLookups } from '../filter-builder.mjs';
import { normalizeFilter } from '../filter-core.mjs';
import { matchName } from '../name-match.mjs';
import { nameHit, searchKey } from '../names.mjs';
import { loadChavrutas, partnersOf, chavrutaEditor, nameCombo } from '../chavruta-ui.mjs';
import { studyChips } from '../study-ui.mjs';
import { studyOf, studyIndex, materialKey, materialNames, entryText } from '../study-core.mjs';

const VIEWS = [['students', 'לפי תלמיד'], ['pairs', 'זוגות'], ['materials', 'חומר לימוד']];
const viewsNow = () => VIEWS.filter(v => v[0] !== 'materials' || ctx.feature('study'));
const narrow = () => matchMedia('(max-width: 640px)').matches;

export function render() {
  const st = {
    seder: param('seder') ?? '', view: viewsNow().some(v => v[0] === param('view')) ? param('view') : loadPref('chavrutasView', 'students'),
    q: param('q') ?? '', history: param('history') === '1', missing: param('missing') === '1', material: param('material') ?? '',
    adv: loadPref('chavrutasAdvFilter', null), advIds: null,
  };
  const study = ctx.feature('study');                       // סבב 11: חומר לימוד לכל סדר
  if (!viewsNow().some(v => v[0] === st.view)) st.view = 'students';
  if (!study) st.material = '';
  return screen('חברותות', async () => {
    let data = await loadChavrutas();
    if (st.history) data = await historyData();
    if (normalizeFilter(st.adv)) st.advIds = await matchFilter(st.adv).catch(() => null);
    if (st.seder && !data.sedarim.some(s => s.id === st.seder)) st.seder = '';
    const host = el('div', {});
    const countEl = el('p', { class: 'page-sub', 'aria-live': 'polite' });
    const sync = () => setParams({ seder: st.seder || null, view: st.view, q: st.q || null, history: st.history ? 1 : null, missing: st.missing ? 1 : null, material: st.material || null });

    async function historyData() { return load('/api/chavrutas?history=1'); }
    async function refresh() {
      data = st.history ? await load('/api/chavrutas?history=1', { fresh: true }) : await loadChavrutas(true);
      draw();
    }

    const people = () => new Map(data.people.map(p => [p.id, p]));
    const sedarim = () => data.sedarim.filter(s => !st.seder || s.id === st.seder);
    const sederName = id => data.sedarim.find(s => s.id === id)?.name ?? id;
    // חיפוש: לפי שם (כולל ראשי תיבות, קיצורים וכינויים) או לפי תווית
    const searchIds = () => {
      const q = st.q.trim();
      if (!q) return null;
      const hits = new Set(matchName(q, data.people, { limit: 60, min: 0.55 }).map(r => r.studentId));
      for (const p of data.people) if (nameHit(p.key ??= searchKey(p.name, p.firstNameFull, p.nickname, p.firstNameEn, p.lastNameEn), q)) hits.add(p.id);
      return hits;
    };
    const labelHit = pair => !!st.q.trim() && String(pair.label ?? '').includes(st.q.trim());
    // חומר הלימוד של כל תלמיד, לפי סדר (מחושב פעם אחת לכל ציור)
    let SI = new Map();
    const studyIn = (id, sederId = null) => { const per = SI.get(id); if (!per) return []; return sederId ? per.get(sederId) ?? [] : [...per].filter(([sid]) => !st.seder || sid === st.seder).flatMap(([, l]) => l); };
    const materialHit = (id, sederId = null) => !st.material || studyIn(id, sederId).some(e => materialKey(e.item.material) === st.material);
    const studySearchHit = id => { const k = materialKey(st.q); return !!k && studyIn(id).some(e => materialKey(e.item.material).includes(k)); };
    const pairVisible = (pair, ids) => (!st.seder || pair.sederId === st.seder)
      && (!st.advIds || st.advIds.has(pair.a) || st.advIds.has(pair.b))
      && (!st.material || materialHit(pair.a, pair.sederId) || materialHit(pair.b, pair.sederId))
      && (!ids || ids.has(pair.a) || ids.has(pair.b) || labelHit(pair) || (study && (studySearchHit(pair.a) || studySearchHit(pair.b))));

    function draw() {
      sync();
      SI = study ? studyIndex(data, data.people.map(p => p.id)) : new Map();
      drawMaterialSel();
      const ids = searchIds();
      const P = people();
      if (st.view === 'pairs') return drawPairs(ids, P);
      if (st.view === 'materials') return drawMaterials(ids, P);
      return drawStudents(ids, P);
    }

    // ===== לפי תלמיד =====
    function studentRows(ids, P) {
      const rows = data.people.filter(p => p.mine && (st.history || !p.left))
        .filter(p => !st.advIds || st.advIds.has(p.id))
        .filter(p => !ids || ids.has(p.id) || data.pairs.some(x => (x.a === p.id || x.b === p.id) && labelHit(x)) || (study && studySearchHit(p.id)))
        .filter(p => materialHit(p.id))
        .map(p => ({ p, cells: sedarim().map(s => ({ seder: s, list: partnersOf(data, p.id, s.id).concat(st.history ? endedOf(p.id, s.id, P) : []), study: study ? studyIn(p.id, s.id) : [] })) }))
        .filter(r => !st.missing || r.cells.some(c => !c.list.length));       // "רק בלי חברותא": לפי החברותות בלבד
      return rows.sort((a, b) => String(a.p.name).localeCompare(String(b.p.name), 'he'));
    }
    const endedOf = (id, sederId, P) => data.pairs.filter(x => x.ended && x.sederId === sederId && (x.a === id || x.b === id)).map(pair => ({ pair, partner: P.get(pair.a === id ? pair.b : pair.a) ?? { id: '?', name: '?' } }));
    const chip = ({ pair, partner }) => el('span', { class: `cv-chip${pair.ended ? ' cv-ended' : ''}${partner.left ? ' cv-left' : ''}`, title: pair.ended ? 'הסתיימה' : partner.left ? 'עזב' : '' },
      el('a', { href: href(`/student/${encodeURIComponent(partner.id)}`) }, partner.name), pair.label ? el('span', { class: 'tag cv-tag' }, pair.label) : null,
      pair.ended ? el('span', { class: 'tag' }, 'הסתיימה') : partner.left ? el('span', { class: 'tag' }, 'עזב') : null);
    const cellBody = (p, c) => {
      const editable = data.canEdit && !p.left;
      const mats = study ? studyChips(data, p.id, c.seder.id) : [];
      const any = c.list.length || mats.length;
      const box = el('div', { class: 'cv-cell' }, any ? [...c.list.map(chip), ...mats] : editable ? null : el('span', { class: 'muted' }, '—'));
      if (editable) box.append(el('button', { type: 'button', class: 'icon-btn cv-edit', 'aria-label': `עריכת ${study ? 'החברותות וחומר הלימוד' : 'החברותות'} של ${p.name} ב${c.seder.name}`, title: 'הוספה ועריכה', onclick: () => openCell(p, c.seder) }, icon(any ? 'edit' : 'plus', { size: 16 })));
      return box;
    };
    function drawStudents(ids, P) {
      const rows = studentRows(ids, P);
      countEl.textContent = `${rows.length} תלמידים · ${data.pairs.filter(x => !x.ended && pairVisible(x, null)).length} זוגות${st.seder ? ` ב${sederName(st.seder)}` : ''}${st.material ? ` · ${materialLabel()}` : ''}`;
      if (!rows.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState('users', 'אין תלמידים להצגה', st.q || st.advIds || st.missing || st.material ? 'נסה לנקות את החיפוש או את הסינון.' : null))); return; }
      if (narrow()) {
        // טלפון: כרטיס לכל תלמיד, שורה לכל סדר
        host.replaceChildren(...[el('div', { class: 'cv-cards' }, rows.slice(0, 300).map(r => el('section', { class: 'card cv-card' },
          el('a', { class: 'cv-card-head', href: href(`/student/${encodeURIComponent(r.p.id)}`) }, avatar(r.p, { size: 32 }), el('strong', {}, r.p.name), r.p.group ? el('span', { class: 'muted' }, r.p.group) : null),
          el('dl', { class: 'cv-dl' }, r.cells.map(c => [el('dt', {}, c.seder.shortName || c.seder.name), el('dd', {}, cellBody(r.p, c))]))))),
        rows.length > 300 ? el('p', { class: 'muted' }, `מוצגים 300 מתוך ${rows.length}. אפשר לצמצם בחיפוש.`) : null].filter(Boolean));
        return;
      }
      host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data cv-table' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'תלמיד'), el('th', { scope: 'col' }, 'קבוצה'), sedarim().map(s => el('th', { scope: 'col' }, s.name)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.p.left ? 'row-muted' : '' },
          el('th', { scope: 'row' }, el('a', { href: href(`/student/${encodeURIComponent(r.p.id)}`) }, r.p.name)),
          el('td', {}, r.p.group ?? ''),
          r.cells.map(c => el('td', { 'data-sort': [...c.study.map(e => e.item.material), ...c.list.map(x => x.partner.name)].join(' ') }, cellBody(r.p, c)))))))));
    }

    // ===== זוגות =====
    function pairRows(ids, P) {
      const order = new Map(data.sedarim.map((s, i) => [s.id, i]));
      return data.pairs.filter(x => pairVisible(x, ids)).map(x => {
        // התלמיד שבהיקף (או הראשון בא״ב) ראשון
        let [a, b] = [P.get(x.a), P.get(x.b)];
        if (!a?.mine && b?.mine) [a, b] = [b, a];
        else if (a?.mine === b?.mine && String(b?.name).localeCompare(String(a?.name), 'he') < 0) [a, b] = [b, a];
        return { x, a: a ?? { id: x.a, name: '?' }, b: b ?? { id: x.b, name: '?' } };
      }).sort((m, n) => (order.get(m.x.sederId) ?? 99) - (order.get(n.x.sederId) ?? 99) || String(m.a.name).localeCompare(String(n.a.name), 'he'));
    }
    function drawPairs(ids, P) {
      const rows = pairRows(ids, P);
      countEl.textContent = `${rows.length} זוגות${st.seder ? ` ב${sederName(st.seder)}` : ''}`;
      if (!rows.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState('users', 'אין חברותות להצגה', data.canEdit ? 'אפשר להוסיף בכפתור "חברותא חדשה", או מכרטיס התלמיד.' : null))); return; }
      const who = s => el('a', { href: href(`/student/${encodeURIComponent(s.id)}`) }, s.name, s.left ? el('span', { class: 'tag', style: { marginInlineStart: '6px' } }, 'עזב') : null);
      const pairStudy = r => (study && !r.x.ended ? studyOf(data, r.x.a, r.x.sederId).filter(e => e.shared && e.pair?.id === r.x.id).map(e => entryText(e.item)).join(', ') : '');
      const actions = r => (data.canEdit && !r.x.ended ? el('div', { class: 'row-actions' },
        button('', () => openCell(r.a, data.sedarim.find(s => s.id === r.x.sederId)), { variant: 'quiet', size: 'sm', iconName: 'edit', ariaLabel: `עריכת החברותות של ${r.a.name}`, title: 'עריכה' })) : null);
      if (narrow()) {
        host.replaceChildren(el('ul', { class: 'cv-pairlist' }, rows.map(r => el('li', { class: `card cv-pair${r.x.ended ? ' cv-ended' : ''}` },
          el('div', { class: 'cv-pair-top' }, el('span', { class: 'tag' }, sederName(r.x.sederId)), r.x.label ? el('span', { class: 'tag cv-tag' }, r.x.label) : null, r.x.ended ? el('span', { class: 'tag' }, 'הסתיימה') : null, actions(r)),
          el('div', { class: 'cv-pair-names' }, who(r.a), el('span', { class: 'muted' }, 'עם'), who(r.b)),
          pairStudy(r) ? el('div', { class: 'st-pair-line' }, icon('list', { size: 14 }), pairStudy(r)) : null))));
        return;
      }
      host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['סדר', 'תלמיד', 'חברותא', ...(study ? ['חומר משותף'] : []), 'תווית', 'נוסף', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.x.ended ? 'row-muted' : '' },
          el('td', { 'data-sort': String(data.sedarim.findIndex(s => s.id === r.x.sederId)).padStart(3, '0') }, sederName(r.x.sederId)),
          el('th', { scope: 'row' }, who(r.a)), el('td', {}, who(r.b)),
          study ? el('td', {}, pairStudy(r)) : null,
          el('td', {}, r.x.label ?? '', r.x.ended ? el('span', { class: 'tag', style: { marginInlineStart: '6px' } }, 'הסתיימה') : null),
          el('td', { 'data-sort': r.x.at ?? '' }, r.x.at ? hebrewDate(String(r.x.at).slice(0, 10), { style: 'short' }) : ''),
          el('td', {}, actions(r))))))));
    }

    // ===== חומר לימוד: כמה לומדים כל חומר בכל סדר =====
    const materialLabel = () => materialNames(data.study ?? []).find(n => n.key === st.material)?.name ?? st.material;
    function materialRows(ids) {
      const order = new Map(data.sedarim.map((s, i) => [s.id, i]));
      const groups = new Map();
      for (const p of data.people) {
        if (!p.mine || p.left) continue;
        if (st.advIds && !st.advIds.has(p.id)) continue;
        if (ids && !ids.has(p.id) && !studySearchHit(p.id)) continue;
        for (const [sid, list] of SI.get(p.id) ?? []) {
          if (st.seder && sid !== st.seder) continue;
          for (const e of list) {
            const key = materialKey(e.item.material);
            if (st.material && key !== st.material) continue;
            const g = groups.get(`${sid}|${key}`) ?? { sederId: sid, key, spell: new Map(), people: new Map() };
            g.spell.set(e.item.material, (g.spell.get(e.item.material) ?? 0) + 1);
            g.people.set(p.id, p);
            groups.set(`${sid}|${key}`, g);
          }
        }
      }
      return [...groups.values()].map(g => ({ ...g, name: [...g.spell].sort((a, b) => b[1] - a[1])[0][0], count: g.people.size }))
        .sort((a, b) => (order.get(a.sederId) ?? 99) - (order.get(b.sederId) ?? 99) || b.count - a.count || a.name.localeCompare(b.name, 'he'));
    }
    const learnersText = n => (n === 1 ? 'לומד אחד' : `${n} לומדים`);
    function drawMaterials(ids) {
      const rows = materialRows(ids);
      countEl.textContent = `${new Set(rows.map(r => r.key)).size} חומרים · ${rows.reduce((n, r) => n + r.count, 0)} רישומים${st.seder ? ` ב${sederName(st.seder)}` : ''}`;
      if (!rows.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState('list', 'לא נרשם חומר לימוד', data.canEdit ? 'מוסיפים חומר לימוד בעריכה של תא בתצוגה "לפי תלמיד", או מכרטיס התלמיד.' : null))); return; }
      const open = r => { st.material = r.key; st.seder = r.sederId; st.view = 'students'; savePref('chavrutasView', 'students'); ctx.softReload?.() ?? draw(); };
      const names = r => { const list = [...r.people.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')); return `${list.slice(0, 6).map(p => p.name).join(', ')}${list.length > 6 ? ` ועוד ${list.length - 6}` : ''}`; };
      const renameBtn = r => (data.canEdit ? button('', () => openRename(r), { variant: 'quiet', size: 'sm', iconName: 'edit', ariaLabel: `שינוי השם "${r.name}" בכל הרשומות`, title: 'איחוד שמות: שינוי השם בכל הרשומות' }) : null);
      if (narrow()) {
        host.replaceChildren(el('ul', { class: 'cv-pairlist' }, rows.map(r => el('li', { class: 'card cv-pair' },
          el('div', { class: 'cv-pair-top' }, el('span', { class: 'tag' }, sederName(r.sederId)), el('strong', { class: 'st-count' }, learnersText(r.count))),
          el('div', { class: 'st-card-name' }, el('button', { type: 'button', class: 'link-btn st-open', onclick: () => open(r) }, r.name), renameBtn(r)),
          el('div', { class: 'muted st-names' }, names(r))))));
        return;
      }
      host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['חומר', 'סדר', 'לומדים', 'מי', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, rows.map(r => el('tr', {},
          el('th', { scope: 'row' }, el('button', { type: 'button', class: 'link-btn st-open', title: 'הצגת הלומדים בתצוגה "לפי תלמיד"', onclick: () => open(r) }, r.name)),
          el('td', { 'data-sort': String(data.sedarim.findIndex(s => s.id === r.sederId)).padStart(3, '0') }, sederName(r.sederId)),
          el('td', { 'data-sort': String(r.count).padStart(5, '0') }, String(r.count)),
          el('td', { class: 'st-names' }, names(r)),
          el('td', {}, el('div', { class: 'row-actions' }, renameBtn(r)))))))));
    }
    function openRename(r) {
      const error = el('p', { class: 'field-error', role: 'alert' });
      const listId = nextId('stn');
      const to = input({ value: r.name, maxlength: 80, list: listId, autocomplete: 'off', 'aria-label': 'השם האחיד' });
      let everywhere = true;
      const scopeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'איפה' });
      const drawScope = () => scopeSeg.replaceChildren(
        el('button', { type: 'button', 'aria-pressed': String(everywhere), onclick: () => { everywhere = true; drawScope(); } }, 'בכל הסדרים'),
        el('button', { type: 'button', 'aria-pressed': String(!everywhere), onclick: () => { everywhere = false; drawScope(); } }, `רק ב${sederName(r.sederId)}`));
      drawScope();
      const save = async () => {
        error.textContent = '';
        if (!to.value.trim()) { error.textContent = 'כתוב את השם האחיד.'; to.focus(); return; }
        try {
          const res = await api('POST', '/api/study/rename', { from: r.name, to: to.value, sederId: everywhere ? null : r.sederId });
          toast(res.count ? `השם עודכן ב־${res.count} רשומות` : 'לא היה מה לעדכן');
          d.close(); refresh();
        } catch (err) { error.textContent = err.message; }
      };
      to.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
      const d = dialog({ title: 'איחוד שמות', size: 'sm',
        body: el('div', { class: 'cv-new' }, el('p', { class: 'muted', style: { margin: 0 } }, `כל הרשומות של "${r.name}" (גם בכתיב אחר של אותו שם) יקבלו את השם החדש. כדי לאחד שני שמות, כתוב כאן את השם השני.`),
          el('datalist', { id: listId }, materialNames(data.study ?? []).map(n => el('option', { value: n.name }))),
          el('div', { class: 'field' }, el('label', { for: to.id || (to.id = nextId('stn')) }, 'השם האחיד'), to), scopeSeg, error),
        actions: [button('עדכון', save, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
      to.focus(); to.select();
    }

    // ===== עריכה =====
    function openCell(p, seder) {
      let changed = false;
      const d = dialog({ title: `${study ? 'חברותות וחומר לימוד' : 'חברותות'} של ${p.name}`, size: 'md',
        body: el('div', { style: { display: 'grid', gap: '10px' } }, el('p', { class: 'muted', style: { margin: 0 } }, `${seder.name}. כל חברותא נרשמת פעם אחת ומופיעה גם אצלו${study ? ', וכך גם חומר שמסומן "לשניהם"' : ''}.`),
          chavrutaEditor({ data, studentId: p.id, sederId: seder.id, study, onChange: next => { if (!st.history) data = next; changed = true; } })),
        actions: [button('סיום', () => d.close(), { variant: 'primary' })],
        onClose: () => { if (changed) refresh(); } });
      return d;
    }
    function openNew() {
      let first = null, second = null;
      const sederSel = el('div', { class: 'segmented cv-seders', role: 'group', 'aria-label': 'סדר' });
      let seder = st.seder || data.sedarim[0]?.id;
      const drawSeders = () => sederSel.replaceChildren(...data.sedarim.map(s => el('button', { type: 'button', 'aria-pressed': String(seder === s.id), onclick: () => { seder = s.id; drawSeders(); } }, s.shortName || s.name)));
      drawSeders();
      const error = el('p', { class: 'field-error', role: 'alert' });
      const label = input({ maxlength: 60, placeholder: 'למשל גירסא, גאולה ומשיח', 'aria-label': 'תווית' });
      const a = nameCombo({ people: data.people, label: 'תלמיד', onPick: x => { first = x; b.input.focus(); }, exclude: () => new Set(second ? [second.id] : []) });
      const b = nameCombo({ people: data.people, label: 'חברותא', onPick: x => { second = x; label.focus(); }, exclude: () => new Set(first ? [first.id] : []) });
      a.input.addEventListener('input', () => { first = null; });
      b.input.addEventListener('input', () => { second = null; });
      const save = async (again = false) => {
        error.textContent = '';
        if (!first || !second) { error.textContent = 'בחר את שני התלמידים מהרשימה שנפתחת בהקלדה.'; (first ? b : a).input.focus(); return; }
        try {
          const r = await api('POST', '/api/chavrutas/save', { sederId: seder, studentId: first.id, partnerId: second.id, label: label.value });
          toast(r.existed ? 'הזוג כבר היה רשום בסדר הזה' : `נשמר: ${first.name} עם ${second.name}`);
          if (again) { b.clear(); second = null; label.value = ''; b.input.focus(); refresh(); }
          else { d.close(); refresh(); }
        } catch (err) { error.textContent = err.message; }
      };
      // תווית שמחוברת לשדה ההקלדה (גם כשהשדה בתוך תיבת הבחירה)
      const lab = (text, control) => {
        const target = control.input ?? (control.matches?.('input') ? control : null);
        if (target && !target.id) target.id = nextId('cv');
        return el('div', { class: 'field' }, target ? el('label', { for: target.id }, text) : el('span', { class: 'field-label' }, text), control);
      };
      const d = dialog({ title: 'חברותא חדשה', size: 'md', body: el('div', { class: 'cv-new' }, lab('סדר', sederSel), lab('תלמיד', a), lab('חברותא', b), lab('תווית (רשות)', label), error,
        el('p', { class: 'field-hint' }, 'אפשר להקליד ראשי תיבות (מ.כ), קיצור (שמ׳), כינוי (מענדי, יוסי) או שם בכתיב אחר. הזוג נרשם פעם אחת ומופיע אצל שניהם.')),
      actions: [button('שמירה', () => save(false), { variant: 'primary' }), button('שמירה והוספת עוד', () => save(true), { title: 'שומר, ומשאיר את אותו תלמיד ואת אותו סדר לחברותא נוספת' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
      a.input.focus();
    }

    // ===== ייצוא =====
    function doExport() {
      const P = people();
      const ids = searchIds();
      if (st.view === 'pairs') {
        const rows = pairRows(ids, P);
        const shared = r => (study && !r.x.ended ? studyOf(data, r.x.a, r.x.sederId).filter(e => e.shared && e.pair?.id === r.x.id).map(e => entryText(e.item)).join(', ') : '');
        exportTable(`חברותות${st.seder ? ` - ${sederName(st.seder)}` : ''}.xlsx`, { sheetName: 'חברותות', columns: [{ header: 'סדר', width: 16 }, { header: 'תלמיד', width: 26 }, { header: 'חברותא', width: 26 }, ...(study ? [{ header: 'חומר משותף', width: 30 }] : []), { header: 'תווית', width: 20 }, { header: 'מצב', width: 12 }],
          rows: rows.map(r => [sederName(r.x.sederId), r.a.name, r.b.name, ...(study ? [shared(r)] : []), r.x.label ?? '', r.x.ended ? 'הסתיימה' : r.a.left || r.b.left ? 'עזב' : 'פעילה']) });
        return;
      }
      if (st.view === 'materials') {
        const rows = materialRows(ids);
        exportTable(`חומר לימוד${st.seder ? ` - ${sederName(st.seder)}` : ''}.xlsx`, { sheetName: 'חומר לימוד', columns: [{ header: 'חומר', width: 30 }, { header: 'סדר', width: 16 }, { header: 'לומדים', width: 10 }, { header: 'מי', width: 60 }],
          rows: rows.map(r => [r.name, sederName(r.sederId), r.count, [...r.people.values()].map(p => p.name).sort((a, b) => a.localeCompare(b, 'he')).join(', ')]) });
        return;
      }
      const rows = studentRows(ids, P);
      const text = list => list.map(x => `${x.partner.name}${x.pair.label ? ` (${x.pair.label})` : ''}`).join(', ');
      const mat = list => list.map(e => entryText(e.item)).join(', ');
      exportTable(`חברותות לפי תלמיד${st.seder ? ` - ${sederName(st.seder)}` : ''}.xlsx`, { sheetName: 'חברותות', columns: [{ header: 'תלמיד', width: 26 }, { header: 'קבוצה', width: 18 },
        ...sedarim().flatMap(s => [{ header: s.name, width: 30 }, ...(study ? [{ header: `חומר - ${s.name}`, width: 30 }] : [])])],
      rows: rows.map(r => [r.p.name, r.p.group ?? '', ...r.cells.flatMap(c => [text(c.list), ...(study ? [mat(c.study)] : [])])]) });
    }

    // ===== סרגל =====
    const sederSeg = el('div', { class: 'segmented cv-seders', role: 'group', 'aria-label': 'סדר' }, [{ id: '', shortName: 'כל הסדרים' }, ...data.sedarim].map(s =>
      el('button', { type: 'button', 'aria-pressed': String(st.seder === s.id), title: s.name ?? '', onclick: e => { st.seder = s.id; for (const x of e.currentTarget.parentElement.children) x.setAttribute('aria-pressed', String(x === e.currentTarget)); draw(); } }, s.id ? (s.shortName || s.name) : s.shortName)));
    const viewSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' }, viewsNow().map(([k, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(st.view === k), onclick: e => { st.view = k; savePref('chavrutasView', k); for (const x of e.currentTarget.parentElement.children) x.setAttribute('aria-pressed', String(x === e.currentTarget)); missingBtn.hidden = k !== 'students'; draw(); } }, label)));
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: st.q, placeholder: study ? 'חיפוש תלמיד, תווית או חומר…' : 'חיפוש תלמיד (גם ראשי תיבות וכינוי) או תווית…', 'aria-label': 'חיפוש בחברותות', oninput: e => { st.q = e.target.value; draw(); } }));
    // סינון לפי חומר לימוד: השמות האחידים, עם מספר התלמידים (שבהיקף) שלומדים כל אחד בסדר שנבחר
    const materialSel = select([['', 'כל החומרים']], { 'aria-label': 'חומר לימוד', class: 'input st-filter', hidden: !study, onchange: e => { st.material = e.target.value; draw(); } });
    function drawMaterialSel() {
      if (!study) return;
      const learners = new Map();
      const mineIds = new Set(data.people.filter(p => p.mine && (st.history || !p.left)).map(p => p.id));
      for (const [pid, per] of SI) {
        if (!mineIds.has(pid)) continue;
        const keys = new Set([...per].filter(([sid]) => !st.seder || sid === st.seder).flatMap(([, list]) => list.map(e => materialKey(e.item.material))));
        for (const k of keys) learners.set(k, (learners.get(k) ?? 0) + 1);
      }
      const names = materialNames(data.study ?? []).filter(n => learners.has(n.key)).map(n => ({ ...n, count: learners.get(n.key) }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'he'));
      if (st.material && !names.some(n => n.key === st.material)) names.unshift({ key: st.material, name: materialLabel(), count: 0 });
      materialSel.replaceChildren(...[['', 'כל החומרים'], ...names.map(n => [n.key, `${n.name} (${n.count})`])].map(([v, t]) => el('option', { value: v, selected: v === st.material }, t)));
      materialSel.classList.toggle('chip-on', !!st.material);
    }
    const toggle = (labelText, key, title) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(st[key]), title, onclick: async e => {
      st[key] = !st[key];
      e.currentTarget.setAttribute('aria-pressed', String(st[key]));
      if (key === 'history') { data = st.history ? await historyData() : await loadChavrutas(); }
      draw();
    } }, labelText);
    const missingBtn = toggle('רק בלי חברותא', 'missing', 'תלמידים שאין להם חברותא בסדר שנבחר (או באחד הסדרים)');
    missingBtn.hidden = st.view !== 'students';
    const historyBtn = toggle('כולל היסטוריה', 'history', 'גם חברותות שהסתיימו, ותלמידים שעזבו');
    const advHost = el('div', {});
    const advBtn = el('button', { class: 'chip', type: 'button', title: 'הסינון המתקדם המשותף: קבוצה, ישיבה, נוכחות ועוד, עם "וגם" / "או"', onclick: () => editAdv() }, icon('sliders', { size: 16 }), 'סינון מתקדם');
    const drawAdv = async () => {
      const lk = normalizeFilter(st.adv) ? await filterLookups().catch(() => ({})) : {};
      advHost.replaceChildren(filterSummary(st.adv, lk, { count: st.advIds?.size ?? null, onEdit: editAdv, onClear: () => { st.adv = null; st.advIds = null; savePref('chavrutasAdvFilter', null); drawAdv(); draw(); } }));
      advBtn.classList.toggle('chip-on', !!normalizeFilter(st.adv));
    };
    const editAdv = () => openFilterDialog({ value: st.adv, hint: 'זוג מוצג כשלפחות אחד משני התלמידים מתאים לסינון.', onApply: async f => { st.adv = f; savePref('chavrutasAdvFilter', f); st.advIds = f ? await matchFilter(f) : null; drawAdv(); draw(); } });

    const page = el('div', { class: 'page cv-page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'חברותות'), countEl),
        el('div', { class: 'page-actions' },
          data.canEdit ? button('חברותא חדשה', openNew, { variant: 'primary', iconName: 'plus' }) : null,
          ctx.can('export') ? button('ייצוא', doExport, { iconName: 'download' }) : null,
          ctx.savedViews?.({ screen: 'chavrutas', filter: () => normalizeFilter(st.adv), apply: v => savePref('chavrutasAdvFilter', v.filter ?? null) }))),
      el('div', { class: 'card filters-card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
        el('div', { class: 'toolbar' }, sederSeg, viewSeg),
        el('div', { class: 'toolbar' }, search, materialSel, missingBtn, historyBtn, advBtn), advHost)),
      host);
    draw();
    drawAdv();
    if (param('new') === '1' && data.canEdit && !ctx.refreshing) { setParams({ new: null }); openNew(); }
    return page;
  });
}

// רוחב המסך השתנה (טלפון מסתובב, חלון שהוקטן): מציירים שוב בתצוגה המתאימה
let lastNarrow = null;
addEventListener('resize', () => {
  const now = narrow();
  if (lastNarrow !== null && now !== lastNarrow && location.pathname === '/chavrutas') ctx.softReload?.();
  lastNarrow = now;
});
lastNarrow = narrow();
