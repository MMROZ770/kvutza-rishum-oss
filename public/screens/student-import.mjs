// ייבוא תלמידים: מגיליון Google (קישור), מקובץ Excel (.xlsx) או מ־CSV.
// שלב 1: בוחרים מקור. שלב 2: לכל עמודה בוחרים שדה (המערכת מנחשת לפי הכותרת), או קובעים ערך קבוע לשדה לכל השורות,
// ורואים תצוגה מקדימה עם הבעיות. שלב 3: הייבוא רץ ברקע (אפשר לצאת מהמסך), ובסוף רואים מה נוצר, מה עודכן ומה נכשל,
// ומתקנים שורות שנכשלו ומנסים שוב.
import { el, api, button, field, input, select, toast, icon, fileToDataUrl, fileSize, hebrewDateTime, invalidateData } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { go, href } from '../nav.mjs';
import { lookups } from './forms.mjs';
import { studentNoTag } from './student-records.mjs';

/** מחליף את התוכן; רכיב שאינו קיים (null) פשוט לא מוצג */
const fill = (host, ...kids) => host.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ''));

const MODES = [['create', 'תלמידים חדשים', 'כל שורה בקובץ היא תלמיד חדש. עמודת מספר מזהה (אם יש) לא בשימוש.'],
  ['upsert', 'עדכון והוספה', 'שורה עם מספר מזהה של תלמיד קיים מעדכנת אותו. שורה בלי מספר מזהה נוספת כתלמיד חדש. מספר שלא קיים במערכת מסומן כשגיאה, כדי שלא ייווצר תלמיד כפול.'],
  ['update', 'רק עדכון', 'כל שורה חייבת מספר מזהה של תלמיד קיים, והפרטים שלו מתעדכנים. לא נוצרים תלמידים חדשים.']];
const STATUS_TEXT = { draft: 'טיוטה', running: 'רץ ברקע', done: 'הסתיים', stopped: 'נעצר' };
const SOURCE_TEXT = { sheet: 'גיליון Google', xlsx: 'קובץ Excel', csv: 'קובץ CSV' };
let lastFile = null;          // הקובץ האחרון שנבחר (כדי לעבור לגיליון אחר באותו קובץ)

export function render([id]) {
  return id ? jobPage(id) : startPage();
}

const canImport = () => ctx.can('students.create') || ctx.can('students.edit');
const back = () => el('a', { href: href('/students'), class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'חזרה למסד התלמידים');
const head = (title, sub, actions = []) => el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, title), sub ? el('p', { class: 'muted', style: { margin: 0 } }, sub) : null), el('div', { class: 'page-actions' }, actions));

// ===== שלב 1: מקור =====
function startPage() {
  return screen('ייבוא תלמידים', async () => {
    if (!canImport()) return el('div', { class: 'page' }, back(), el('div', { class: 'card' }, el('div', { class: 'empty' }, icon('lock', { size: 36 }), el('h3', {}, 'אין לך הרשאה לייבא תלמידים'))));
    const recent = (await api('GET', '/api/students/imports').catch(() => ({ imports: [] }))).imports;
    const url = input({ type: 'url', dir: 'ltr', placeholder: 'https://docs.google.com/spreadsheets/d/…', 'aria-label': 'קישור לגיליון Google' });
    const readSheet = button('קריאת הגיליון', async () => {
      if (!/docs\.google\.com\/spreadsheets\/d\//.test(url.value)) { toast('צריך קישור לגיליון Google (docs.google.com/spreadsheets/...)', { kind: 'error' }); url.focus(); return; }
      try { const r = await api('POST', '/api/students/import/parse', { kind: 'sheet', url: url.value.trim() }); go(`/students/import/${r.id}`); }
      catch (err) { toast(err.message, { kind: 'error', duration: 12_000 }); }
    }, { variant: 'primary', iconName: 'table', busyLabel: 'קורא…' });
    url.addEventListener('keydown', e => { if (e.key === 'Enter') readSheet.click(); });

    const fileInput = el('input', { type: 'file', accept: '.xlsx,.csv,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', hidden: true, 'aria-label': 'בחירת קובץ' });
    const status = el('p', { class: 'muted', 'aria-live': 'polite', style: { margin: 0 } });
    const readFile = async (file, sheet) => {
      if (!file) return;
      if (file.size > 15_000_000) { toast('הקובץ גדול מדי (עד 15MB)', { kind: 'error' }); return; }
      status.textContent = `קורא את ${file.name} (${fileSize(file.size)})…`;
      try {
        lastFile = file;
        const r = await api('POST', '/api/students/import/parse', { kind: 'file', name: file.name, dataUrl: await fileToDataUrl(file), sheet });
        go(`/students/import/${r.id}`, r.sheets?.length > 1 ? { sheets: r.sheets.join('|'), sheet: r.sheet } : {});
      } catch (err) { status.textContent = ''; toast(err.message, { kind: 'error', duration: 10_000 }); }
    };
    fileInput.addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; readFile(f); });
    const drop = el('div', { class: 'drop-zone', tabindex: '0', role: 'button', 'aria-label': 'בחירת קובץ Excel או CSV, או גרירה לכאן',
      onclick: () => fileInput.click(), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } } },
    icon('upload', { size: 30 }), el('strong', {}, 'בחירת קובץ, או גרירה לכאן'), el('span', { class: 'muted' }, 'Excel (xlsx) או CSV'));
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => { e.preventDefault(); readFile(e.dataTransfer.files?.[0]); });

    const template = button('קובץ לדוגמה', async () => {
      const { downloadXlsx } = await import('../xlsx.mjs');
      const cols = ['מספר מזהה', 'שם משפחה', 'שם פרטי', 'קבוצה', 'ישיבה', 'שנת קבוצה', 'פלאפון', 'מייל', 'תאריך לידה', 'תאריך לידה עברי', 'שם האב', 'טלפון האב', 'מייל האב', 'שם האם', 'טלפון האם', 'עיר', 'תמונה'];
      downloadXlsx('ייבוא תלמידים - קובץ לדוגמה', { sheetName: 'תלמידים', columns: cols.map(header => ({ header, width: 16 })),
        rows: [['', 'כהן', 'מנחם מענדל', 'פרידמן', 'צפת', 'תשפ״ז', '929-555-0123', 'name@example.com', '14/03/2007', 'כ״ג אדר תשס״ז', 'יוסף', '718-555-0123', '', 'שרה', '+972-50-555-0123', 'ברוקלין', 'https://drive.google.com/file/d/…/view']] });
    }, { variant: 'quiet', iconName: 'download' });

    return el('div', { class: 'page' }, back(),
      head('ייבוא תלמידים', 'מגיליון Google, מקובץ Excel או מ־CSV. בשלב הבא בוחרים לכל עמודה לאיזה שדה היא נכנסת, ורואים תצוגה מקדימה לפני שמתחילים.', [template]),
      el('div', { class: 'grid-2' },
        el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'קישור לגיליון Google')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
          field('הקישור לגיליון', url, { hint: 'הגיליון צריך להיות משותף ב"כל מי שיש לו את הקישור – צפייה". אם הוא פרטי: קובץ ← הורדה ← Microsoft Excel, ומעלים את הקובץ כאן.' }),
          el('div', { class: 'form-actions' }, readSheet))),
        el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'קובץ מהמחשב')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
          drop, fileInput, status))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'שדה התמונה')), el('div', { class: 'card-body' },
        el('p', { style: { margin: 0 } }, 'עמודה עם קישור לתמונה ב־Google Drive מיובאת כתמונת התלמיד. התמונה צריכה להיות משותפת ב"כל מי שיש לו את הקישור". תמונה שאין אליה גישה מסומנת בשורה שלה, ואפשר לנסות שוב אחרי ששיתפו אותה.'))),
      recent.length ? el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'ייבואים אחרונים')), el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['מקור', 'מתי', 'מצב', 'נוצרו', 'עודכנו', 'נכשלו', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, recent.map(j => el('tr', {},
          el('th', { scope: 'row' }, el('a', { href: href(`/students/import/${j.id}`) }, j.source?.name ?? SOURCE_TEXT[j.source?.kind] ?? 'ייבוא'), j.by && j.by !== ctx.me.name ? el('div', { class: 'muted' }, j.by) : null),
          el('td', {}, hebrewDateTime(j.createdAt)), el('td', {}, statusPill(j.status)), el('td', { class: 'num' }, String(j.counts.created)), el('td', { class: 'num' }, String(j.counts.updated)),
          el('td', { class: 'num' }, j.counts.failed ? el('span', { class: 'pill pill-absent' }, String(j.counts.failed)) : '0'),
          el('td', {}, el('a', { class: 'btn btn-quiet btn-sm', href: href(`/students/import/${j.id}`) }, 'פתיחה')))))))) : null);
  });
}

const statusPill = s => el('span', { class: `pill ${s === 'done' ? 'pill-present' : s === 'running' ? 'pill-approved' : s === 'stopped' ? 'pill-late' : 'pill-none'}` }, STATUS_TEXT[s] ?? s);

// ===== שלבים 2–3 =====
function jobPage(id) {
  return screen('ייבוא תלמידים', async alive => {
    const job = await api('GET', `/api/students/import/job?id=${encodeURIComponent(id)}`);
    return job.status === 'draft' ? mappingView(job) : progressView(job, alive);
  });
}

function mappingView(job) {
  const fields = job.fields;
  const mapping = { ...job.mapping };
  const fixed = Object.entries(job.fixed ?? {});
  const options = { ...job.options };
  let look = null;
  lookups().then(l => { look = l; drawFixed(); }).catch(() => {});

  // ----- מצב -----
  const modeHint = el('p', { class: 'field-hint', style: { margin: 0 } });
  const modeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'מה לעשות עם השורות' }, MODES.filter(([m]) => (m !== 'update' || ctx.can('students.edit')) && (m === 'update' || ctx.can('students.create'))).map(([value, text]) =>
    el('button', { type: 'button', 'aria-pressed': String(options.mode === value), onclick: e => { options.mode = value; for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); paintMode(); changed(); } }, text)));
  const paintMode = () => { modeHint.textContent = MODES.find(m => m[0] === options.mode)[2]; };
  paintMode();
  const dateOrder = select([['dmy', 'יום/חודש/שנה (14/03/2007)'], ['mdy', 'חודש/יום/שנה (03/14/2007)']], { value: options.dateOrder, 'aria-label': 'סדר בתאריכים', onchange: e => { options.dateOrder = e.target.value; changed(); } });

  // ----- התאמת עמודות -----
  const selects = [];
  const samples = i => [...new Set(job.sample.map(r => r[i]).filter(Boolean))].slice(0, 3);
  const mapRows = job.headers.map((h, i) => {
    const sel = select([['', 'לא לייבא'], ...fields.map(f => [f.key, f.label])], { value: mapping[i] ?? '', 'aria-label': `השדה של העמודה ${h}`, onchange: e => {
      const v = e.target.value;
      if (v) for (const [col, f] of Object.entries(mapping)) if (f === v && Number(col) !== i) { delete mapping[col]; selects[col].value = ''; }   // שדה אחד לעמודה אחת
      if (v) mapping[i] = v; else delete mapping[i];
      paintRow(i); changed();
    } });
    selects[i] = sel;
    return el('tr', { 'data-col': i }, el('th', { scope: 'row' }, h, el('div', { class: 'map-inline' }, samples(i).join(' · '))), el('td', { class: 'map-samples' }, samples(i).map(s => el('span', { class: 'sample' }, s))), el('td', {}, sel));
  });
  const paintRow = i => mapRows[i].classList.toggle('row-muted', !mapping[i]);
  job.headers.forEach((_, i) => paintRow(i));

  // ----- ערכים קבועים -----
  const fixedHost = el('div', { class: 'fixed-list' });
  const FIXABLE = fields.filter(f => !['studentNo', 'photo', 'lastName', 'firstName', 'firstNameFull'].includes(f.key));
  function valueControl(key, value, onInput) {
    const opts = !look ? null : key === 'groupId' ? look.groups : key === 'yeshivaId' ? look.yeshivot : key === 'dormId' ? look.dorms.filter(d => d.is_active) : null;
    if (opts) return select([['', 'בחירה…'], ...opts.map(o => [o.id, o.name])], { value, 'aria-label': 'הערך', onchange: e => onInput(e.target.value) });
    if (key === 'kvutzaYear' && look) return select([['', 'בחירה…'], ...look.kvutzaYears.map(y => [y, y])], { value, 'aria-label': 'הערך', onchange: e => onInput(e.target.value) });
    if (key === 'status') return select([['', 'בחירה…'], ['active', 'פעיל'], ['trial', 'ניסיון'], ['suspended', 'מושהה'], ['left', 'עזב']], { value, 'aria-label': 'הערך', onchange: e => onInput(e.target.value) });
    if (key === 'enrolledOn' || key === 'birthDate') return input({ type: 'date', value, 'aria-label': 'הערך', onchange: e => onInput(e.target.value) });
    return input({ value, 'aria-label': 'הערך', oninput: e => onInput(e.target.value) });
  }
  function drawFixed() {
    fill(fixedHost, ...fixed.map((pair, n) => {
      const keySel = select([['', 'שדה…'], ...FIXABLE.map(f => [f.key, f.label])], { value: pair[0], 'aria-label': 'שדה', onchange: e => { pair[0] = e.target.value; pair[1] = ''; drawFixed(); changed(); } });
      return el('div', { class: 'fixed-row' }, keySel, pair[0] ? valueControl(pair[0], pair[1], v => { pair[1] = v; changed(); }) : el('span', {}),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת הערך הקבוע', title: 'הסרה', onclick: () => { fixed.splice(n, 1); drawFixed(); changed(); } }, icon('x', { size: 16 })));
    }), fixed.length ? null : el('p', { class: 'muted', style: { margin: 0 } }, 'למשל: כל התלמידים בקובץ שייכים לאותה קבוצה, או לאותה שנת קבוצה.'));
  }
  drawFixed();

  // ----- תצוגה מקדימה -----
  const previewHost = el('div', { 'aria-live': 'polite' });
  const startBtn = button('התחלת הייבוא', async () => {
    try { await api('POST', '/api/students/import/start', body()); invalidateData(); go(`/students/import/${job.id}`, {}, { replace: true }); }
    catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
  }, { variant: 'primary', iconName: 'upload', busyLabel: 'מתחיל…' });
  const body = () => ({ id: job.id, mapping, fixed: Object.fromEntries(fixed.filter(([k, v]) => k && v)), options });
  let timer = null;
  let turn = 0;
  function changed() { clearTimeout(timer); timer = setTimeout(preview, 350); }
  async function preview() {
    const mine = ++turn;
    previewHost.classList.add('loading');
    try {
      const p = await api('POST', '/api/students/import/preview', body());
      if (mine !== turn) return;
      const ready = p.create + p.update;
      startBtn.querySelector('.btn-label').textContent = ready ? `התחלת הייבוא (${ready} ${options.mode === 'create' ? 'תלמידים חדשים' : 'שורות'})` : 'התחלת הייבוא';
      const action = a => el('span', { class: `pill ${a === 'failed' ? 'pill-absent' : a === 'update' ? 'pill-approved' : 'pill-present'}` }, a === 'failed' ? 'בעיה' : a === 'update' ? 'עדכון' : 'חדש');
      fill(previewHost, 
        el('div', { class: 'stat-grid' }, tile('ייווצרו', p.create, 'present'), options.mode !== 'create' ? tile('יעודכנו', p.update, 'approved') : null, tile('שורות עם בעיה', p.bad, p.bad ? 'absent' : 'none'), tile('שורות בקובץ', p.total, 'none')),
        p.bad ? el('div', { class: 'notice' }, icon('alert'), el('div', {}, el('strong', {}, `${p.bad} שורות עם בעיה. `), 'הן יסומנו בסוף הייבוא עם הסיבה, ואפשר יהיה לתקן אותן ולנסות שוב. השאר ייובאו כרגיל.',
          el('ul', { class: 'problem-list' }, p.byCode.map(c => el('li', {}, `${c.text}: ${c.n}`))),
          el('details', {}, el('summary', {}, 'אילו שורות'), el('ul', { class: 'problem-list' }, p.examples.map(x => el('li', {}, el('strong', {}, `שורה ${x.line}: `), x.reason)))))) : null,
        p.fields.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data preview-table' },
          el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'שורה'), el('th', { scope: 'col' }, ''), p.fields.map(f => el('th', { scope: 'col' }, f.label)))),
          el('tbody', {}, p.sample.map(r => el('tr', { class: r.action === 'failed' ? 'row-bad' : '' }, el('td', { class: 'num' }, String(r.line)), el('td', {}, action(r.action), r.errors.length ? el('div', { class: 'row-error' }, r.errors.join(' · ')) : null),
            p.fields.map(f => el('td', { dir: /phone|Phone|email|Email|studentNo|photo|En$/.test(f.key) ? 'ltr' : null, class: f.key === 'photo' ? 'cell-clip' : null }, String(r.values[f.key] ?? '')))))))) : null);
    } catch (err) { if (mine === turn) fill(previewHost, el('div', { class: 'notice notice-error' }, icon('alert'), err.message)); }
    finally { if (mine === turn) previewHost.classList.remove('loading'); }
  }
  preview();

  const sheets = new URL(location.href).searchParams.get('sheets')?.split('|') ?? [];
  const sheetSel = sheets.length > 1 && lastFile ? select(sheets.map(s => [s, s]), { value: job.source?.sheet ?? sheets[0], 'aria-label': 'גיליון בקובץ', onchange: async e => {
    try { const r = await api('POST', '/api/students/import/parse', { kind: 'file', name: lastFile.name, dataUrl: await fileToDataUrl(lastFile), sheet: e.target.value }); go(`/students/import/${r.id}`, { sheets: sheets.join('|'), sheet: e.target.value }, { replace: true }); }
    catch (err) { toast(err.message, { kind: 'error' }); }
  } }) : null;

  return el('div', { class: 'page import-page' },
    el('a', { href: href('/students/import'), class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'מקור אחר'),
    head('התאמת העמודות', `${job.source?.name ?? SOURCE_TEXT[job.source?.kind] ?? ''} · ${job.total} שורות`, sheetSel ? [el('label', { class: 'inline-label' }, el('span', {}, 'גיליון:'), sheetSel)] : []),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '1. מה לעשות עם השורות')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      modeSeg, modeHint, el('label', { class: 'inline-label' }, el('span', {}, 'תאריכים בקובץ:'), dateOrder))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '2. לאיזה שדה נכנסת כל עמודה')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'המערכת ניחשה לפי הכותרות. עמודה שלא צריך: "לא לייבא". קבוצה, ישיבה ופנימייה נמצאות לפי השם שלהן ברשימה. תא ריק לא מוחק ערך קיים.'),
      el('div', { class: 'table-wrap' }, el('table', { class: 'data map-table' }, el('thead', {}, el('tr', {}, ['עמודה בקובץ', 'לדוגמה', 'שדה במערכת'].map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, mapRows))))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '3. ערך קבוע לכל השורות (לא חובה)')), el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      fixedHost, el('div', {}, button('הוספת ערך קבוע', () => { fixed.push(['', '']); drawFixed(); }, { iconName: 'plus', size: 'sm' })))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '4. תצוגה מקדימה')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } }, previewHost)),
    el('div', { class: 'form-actions sticky-actions' }, startBtn, el('span', { class: 'muted' }, 'הייבוא רץ ברקע. אפשר לצאת מהמסך ולחזור.')));
}

const tile = (text, n, tone) => el('div', { class: `card stat-card tone-${tone}` }, el('div', { class: 'card-body stat' }, el('span', { class: 'stat-label' }, text), el('strong', { class: 'stat-value num' }, String(n ?? 0))));

function progressView(first, alive) {
  let job = first;
  const top = el('div', {});
  const failedHost = el('div', {});
  const photoHost = el('div', {});
  const doneHost = el('div', {});
  const headerHost = el('div', {});
  let lastFailedKey = null;
  let editing = false;

  function paint() {
    const c = job.counts;
    const processed = c.total - c.pending;
    const pct = c.total ? Math.round((processed / c.total) * 100) : 100;
    const running = job.status === 'running';
    fill(headerHost, head(running ? 'הייבוא רץ…' : job.status === 'stopped' ? 'הייבוא נעצר' : 'הייבוא הסתיים', `${job.source?.name ?? SOURCE_TEXT[job.source?.kind] ?? ''} · ${c.total} שורות`, [
      running ? button('עצירה', async () => { await api('POST', '/api/students/import/stop', { id: job.id }).catch(err => toast(err.message, { kind: 'error' })); refresh(); }, { iconName: 'stop' }) : null,
      job.status === 'stopped' && c.pending ? button('המשך', async () => { try { await api('POST', '/api/students/import/start', { id: job.id }); refresh(); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'primary', iconName: 'refresh' }) : null,
      !running ? button('ייצוא התוצאות', () => exportResults(job), { iconName: 'download', variant: 'quiet' }) : null,
      el('a', { class: 'btn btn-secondary', href: href('/students/import') }, icon('plus'), el('span', { class: 'btn-label' }, 'ייבוא חדש'))]));
    fill(top, 
      el('div', { class: 'import-progress' }, el('div', { class: 'progress-line' }, el('span', { class: 'att-bar progress-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': 'התקדמות הייבוא' },
        el('span', { style: { width: `${pct}%` } })), el('strong', { class: 'num' }, `${pct}%`)),
      el('p', { class: 'muted', style: { margin: 0 } }, running ? `טופלו ${processed} מתוך ${c.total} שורות. אפשר לצאת מהמסך: הייבוא ממשיך ברקע.` : job.status === 'stopped' ? `טופלו ${processed} מתוך ${c.total}. ${c.pending} שורות עוד לא טופלו.` : `טופלו כל ${c.total} השורות.`)),
      el('div', { class: 'stat-grid' }, tile('נוצרו', c.created, 'present'), tile('עודכנו', c.updated, 'approved'), tile('נכשלו', c.failed, c.failed ? 'absent' : 'none'), tile('נשארו', c.pending, c.pending ? 'late' : 'none'),
        c.photos || c.photoFailed ? tile('תמונות שיובאו', c.photos, 'present') : null, c.photoFailed ? tile('תמונות שלא יובאו', c.photoFailed, 'absent') : null));
    paintFailed();
    paintPhotos();
    paintDone();
  }

  // ----- שורות שנכשלו: תיקון וניסיון חוזר -----
  function paintFailed() {
    const running = job.status === 'running';
    const key = `${running}|${job.failed.map(f => `${f.index}:${f.code}`).join(',')}`;
    if (key === lastFailedKey || editing) return;
    lastFailedKey = key;
    if (!job.failed.length) { fill(failedHost, ); return; }
    const mapped = Object.keys(job.mapping).map(Number).sort((a, b) => a - b);
    const cols = mapped.length ? mapped : job.headers.map((_, i) => i);
    const edits = new Map();
    let shown = 60;
    const list = el('div', { class: 'fix-list' });
    const draw = () => fill(list, ...job.failed.slice(0, shown).map(f => el('div', { class: 'fix-row' },
      el('div', { class: 'fix-head' }, el('strong', {}, `שורה ${f.line}`), el('span', { class: 'pill pill-absent' }, f.code), el('span', { class: 'row-error' }, f.reason)),
      running ? null : el('div', { class: 'fix-fields' }, cols.map(c => {
        const box = input({ value: f.values[c] ?? '', 'aria-label': `${job.headers[c]} בשורה ${f.line}`, dir: 'auto', oninput: e => {
          editing = true;
          const vals = edits.get(f.index) ?? [...f.values];
          vals[c] = e.target.value; edits.set(f.index, vals);
          retryFixed.disabled = false;
        } });
        return el('label', { class: 'fix-field' }, el('span', {}, job.headers[c]), box);
      })))), job.failed.length > shown ? button(`הצגת עוד ${job.failed.length - shown}`, () => { shown += 100; draw(); }, { variant: 'quiet', size: 'sm' }) : null);
    draw();
    const retry = async payload => {
      try {
        const r = await api('POST', '/api/students/import/retry', { id: job.id, ...payload });
        toast(r.rows ? `${r.rows} שורות נשלחו שוב` : 'נשלח שוב'); editing = false; lastFailedKey = null; refresh();
      } catch (err) { toast(err.message, { kind: 'error' }); }
    };
    const retryFixed = button('ניסיון חוזר לשורות שתוקנו', () => retry({ rows: [...edits].map(([index, values]) => ({ index, values })) }), { variant: 'primary', iconName: 'refresh', busyLabel: 'שולח…' });
    retryFixed.disabled = true;
    fill(failedHost, el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, `שורות שנכשלו (${job.failed.length})`)), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      running ? el('p', { class: 'muted', style: { margin: 0 } }, 'בסוף הייבוא אפשר יהיה לתקן את השורות האלה ולנסות שוב.')
        : el('p', { class: 'field-hint', style: { margin: 0 } }, 'מתקנים את הערך בשורה ולוחצים "ניסיון חוזר". אם הבעיה הייתה ברשימות המערכת (למשל ישיבה שלא הייתה ברשימה ונוספה), אפשר לנסות שוב את כל השורות בלי שינוי.'),
      list,
      running ? null : el('div', { class: 'form-actions' }, retryFixed, button('ניסיון חוזר לכל השורות שנכשלו', () => retry({ failed: true }), { iconName: 'refresh', busyLabel: 'שולח…' })))));
  }

  function paintPhotos() {
    const bad = job.done.filter(d => d.photo && d.photo !== 'ok');
    if (!bad.length || job.status === 'running') { fill(photoHost, ); return; }
    const by = new Map();
    for (const d of bad) by.set(d.photo, (by.get(d.photo) ?? 0) + 1);
    fill(photoHost, el('div', { class: 'notice' }, icon('image'), el('div', { style: { display: 'grid', gap: '6px' } },
      el('strong', {}, `${bad.length} תמונות לא יובאו (התלמידים עצמם נשמרו).`),
      el('ul', { class: 'problem-list' }, [...by].map(([code, n]) => el('li', {}, `${job.codes[code] ?? code}: ${n}`))),
      el('div', {}, button('ניסיון חוזר לתמונות', async () => {
        try { await api('POST', '/api/students/import/retry', { id: job.id, photos: true }); refresh(); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { size: 'sm', iconName: 'refresh' })))));
  }

  function paintDone() {
    if (!job.done.length) { fill(doneHost, ); return; }
    const photo = d => (!d.photo ? '' : d.photo === 'ok' ? el('span', { class: 'pill pill-present' }, 'יובאה') : el('span', { class: 'pill pill-absent', title: job.codes[d.photo] ?? d.photo }, 'לא יובאה'));
    fill(doneHost, el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, `נשמרו (${job.counts.created + job.counts.updated})`), job.done.length >= 300 ? el('span', { class: 'muted' }, 'מוצגות 300 האחרונות') : null),
      el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['שורה', 'תלמיד', 'מספר מזהה', 'מה נעשה', 'תמונה'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, [...job.done].reverse().map(d => el('tr', {}, el('td', { class: 'num' }, String(d.line)),
          el('th', { scope: 'row' }, el('a', { href: href(`/student/${encodeURIComponent(d.id)}`) }, d.name || d.id), d.warning === 'SAME_NAME' ? el('div', { class: 'row-warn' }, 'יש עוד תלמיד בשם הזה') : null),
          el('td', {}, studentNoTag(d.studentNo)), el('td', {}, el('span', { class: `pill ${d.status === 'created' ? 'pill-present' : 'pill-approved'}` }, d.status === 'created' ? 'נוצר' : d.changed === 0 ? 'ללא שינוי' : 'עודכן')),
          el('td', {}, photo(d)))))))));
  }

  let timer = null;
  async function refresh() {
    clearTimeout(timer);
    if (!alive()) return;
    try { job = await api('GET', `/api/students/import/job?id=${encodeURIComponent(job.id)}`); paint(); }
    catch { /* ננסה שוב */ }
    if (job.status === 'running' && alive()) timer = setTimeout(refresh, 1000);
    else invalidateData();
  }
  paint();
  if (job.status === 'running') timer = setTimeout(refresh, 800);
  return el('div', { class: 'page import-page' }, back(), headerHost, el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } }, top)), photoHost, failedHost, doneHost);
}

async function exportResults(job) {
  const { downloadXlsx } = await import('../xlsx.mjs');
  const rows = [...job.failed.map(f => [f.line, 'נכשל', [f.values?.[Number(Object.keys(job.mapping).find(k => job.mapping[k] === 'lastName'))], f.values?.[Number(Object.keys(job.mapping).find(k => ['firstNameFull', 'firstName'].includes(job.mapping[k])))]].filter(Boolean).join(' '), '', f.reason, '']),
    ...job.done.map(d => [d.line, d.status === 'created' ? 'נוצר' : 'עודכן', d.name, d.studentNo, '', d.photo ? (d.photo === 'ok' ? 'יובאה' : job.codes[d.photo] ?? d.photo) : ''])].sort((a, b) => a[0] - b[0]);
  downloadXlsx(`תוצאות ייבוא - ${job.source?.name ?? 'תלמידים'}`, { sheetName: 'תוצאות', columns: [{ header: 'שורה', type: 'number', width: 8 }, { header: 'תוצאה', width: 10 }, { header: 'תלמיד', width: 24 }, { header: 'מספר מזהה', width: 12 }, { header: 'סיבה', width: 50 }, { header: 'תמונה', width: 20 }], rows });
}
