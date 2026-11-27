// קבלת תלמידים: אסיפת ההיכרות. בנוי לטלפון או לטאבלט בדלת: מחפשים תלמיד, נוגעים בשורה, מאשרים את הטלפון, מצלמים את הטופס.
//   /admissions/assembly
//   ?q=<חיפוש>   ?view=all|waiting|attended|blocked|noscan   ?a=<מזהה מועמד> (חלונית הסימון שלו)
// כאן נקבעות רק העובדות (הגיע, השתתף, הטלפון, הטופס הסרוק). "מאושר לשיבוץ" מחושב מהן בשרת.
import { el, api, icon, button, dialog, toast, undoToast, input, emptyState, errorState, skeleton, fileSize, hebrewDateTime } from '../ui.mjs';
import { setParams } from '../nav.mjs';
import { applicantName, stageLabel } from '../adm-shared.mjs';
import { face, openCheckin, checkinMessage, uploadScans, filePicker, scanUrl } from '../adm-card-flow.mjs';

const VIEWS = [['all', 'כל המתקבלים', 'accepted'], ['waiting', 'עוד לא הגיעו לאסיפה', 'waiting'], ['attended', 'השתתפו', 'attended'], ['blocked', 'השתתפו ועוד לא מאושרים', 'blocked'], ['noscan', 'בלי טופס סרוק', 'noScan']];
const IN_VIEW = {
  all: r => r.accepted || r.assemblyAt,
  waiting: r => r.accepted && !r.assemblyAt,
  attended: r => !!r.assemblyAt,
  blocked: r => r.accepted && r.assemblyAt && !r.approvedAt,
  noscan: r => r.assemblyAt && !r.introFile,
};
const PAGE = 120;
const norm = text => String(text ?? '').replace(/["'`׳״.,_-]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const finder = text => { const words = norm(text).split(' ').filter(Boolean); return r => { const hay = `${norm(`${r.lastName} ${r.firstName} ${r.nickname ?? ''} ${r.yeshiva ?? ''}`)} ${r.no}`; return words.every(w => hay.includes(w)); }; };
/** מילים משם קובץ שיכולות להיות שם של תלמיד (בלי מספרים, סיומת ומילים כמו "טופס" ו"סריקה") */
const guessFromFile = name => norm(String(name ?? '').replace(/\.[a-z0-9]{1,6}$/i, '').replace(/[\d()[\]#]/g, ' ')).split(' ')
  .filter(w => w.length >= 2 && /[א-ת]/.test(w) && !['טופס', 'היכרות', 'סריקה', 'סרוק', 'תקנון', 'מס', 'מספר'].includes(w)).join(' ');

let screen = null;

export async function render(host, { params }) {
  const state = { q: '', view: 'all', limit: PAGE };
  let data = null;
  let rows = [];
  let open = null;                     // חלונית הסימון הפתוחה
  const counters = el('div', { class: 'admd-counters', role: 'status' });
  const chips = el('div', { class: 'chips admd-door-views', role: 'group', 'aria-label': 'מי מוצג' });
  const list = el('div', { class: 'admd-door-list', role: 'list' });
  const tray = el('section', { class: 'card admd-tray', id: 'admd-tray' });
  const note = el('p', { class: 'muted small admd-door-count', role: 'status' });
  const desktop = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const search = input({ type: 'search', class: 'input admd-door-search', placeholder: 'שם או מספר פנייה', 'aria-label': 'חיפוש תלמיד לפי שם או מספר', autocomplete: 'off', enterkeyhint: 'search' });
  let urlTimer = null;
  search.addEventListener('input', () => { state.q = search.value; state.limit = PAGE; drawList(); clearTimeout(urlTimer); urlTimer = setTimeout(() => setParams({ q: state.q || null }), 400); });
  // Enter כשנשארה תוצאה אחת: פותח אותה
  search.addEventListener('keydown', e => { if (e.key !== 'Enter') return; const only = list.querySelectorAll('.admd-door-row'); if (only.length === 1) { e.preventDefault(); only[0].click(); } });

  const read = p => {
    state.q = p.get('q') ?? '';
    state.view = VIEWS.some(v => v[0] === p.get('view')) ? p.get('view') : 'all';
  };

  async function load() {
    data = await api('GET', '/api/admissions/assembly/list?all=1');
    rows = data.rows;
  }
  async function reload() {
    try { await load(); } catch (error) { toast(error.message, { kind: 'error' }); return; }
    draw();
  }
  const patch = row => { const i = rows.findIndex(r => r.id === row.id); if (i >= 0) rows[i] = { ...rows[i], ...row }; };

  // ===== מונים וסינון =====
  function drawCounters() {
    const c = data.counters;
    const tile = (label, value, of) => el('div', { class: 'admd-counter' }, el('strong', {}, String(value)), el('span', {}, label), of != null ? el('small', { class: 'muted' }, `מתוך ${of}`) : null);
    counters.replaceChildren(tile('הגיעו', c.arrived, c.accepted), tile('השתתפו באסיפה', c.attended, c.accepted), tile('טפסים נסרקו', c.scanned, c.attended), tile('מאושרים לשיבוץ', c.approved, c.accepted));
    chips.replaceChildren(...VIEWS.map(([k, label, count]) => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(state.view === k),
      onclick: () => { state.view = k; state.limit = PAGE; setParams({ view: k === 'all' ? null : k }); draw(); } }, label, el('span', { class: 'chip-count' }, String(c[count] ?? 0)))));
  }

  // ===== הרשימה =====
  const pill = r => (r.approvedAt ? el('span', { class: 'pill pill-approved' }, icon('checkCircle', { size: 14 }), 'מאושר לשיבוץ')
    : r.assemblyAt ? el('span', { class: 'pill pill-present' }, icon('check', { size: 14 }), 'השתתף')
      : r.arrivedAt ? el('span', { class: 'pill pill-late' }, 'הגיע') : el('span', { class: 'pill pill-unmarked' }, 'עוד לא הגיע'));
  function rowNode(r) {
    const extra = [
      !r.accepted ? el('span', { class: 'tag tag-internal' }, r.decision ? stageLabel(r.stage) : 'עוד לא התקבל') : null,
      r.assemblyAt && !r.introFile ? el('span', { class: 'tag tag-internal' }, 'חסר טופס סרוק') : null,
      r.assemblyAt && r.introFile ? el('span', { class: 'tag tag-ok' }, 'הטופס נסרק') : null,
      r.phoneDiffers ? el('span', { class: 'tag' }, 'מסר טלפון אחר') : null,
      r.assemblyAt && !r.approvedAt && r.blockers?.length ? el('span', { class: 'admd-door-block' }, `מעכב: ${r.blockers.join(', ')}`) : null,
    ].filter(Boolean);
    return el('button', { type: 'button', class: `admd-door-row${r.assemblyAt ? ' is-in' : ''}`, role: 'listitem', 'data-id': r.id, onclick: () => checkin(r) },
      face(r, { size: 46 }),
      el('span', { class: 'admd-door-who' }, el('span', { class: 'admd-door-name' }, applicantName(r), r.nickname ? el('span', { class: 'muted' }, ` (${r.nickname})`) : null),
        el('span', { class: 'admd-door-sub' }, [`מס׳ ${r.no}`, r.yeshiva].filter(Boolean).join(' · '))),
      el('span', { class: 'admd-door-state' }, pill(r)),
      extra.length ? el('span', { class: 'admd-door-extra' }, extra) : null);
  }
  function drawList() {
    const inView = rows.filter(IN_VIEW[state.view]);
    const hit = finder(state.q);
    let shown = state.q.trim() ? inView.filter(hit) : inView;
    // מי שמגיע לדלת ואינו ברשימת המתקבלים: מופיע בחיפוש, מסומן, ואפשר לרשום גם אותו
    const others = state.q.trim() && state.view === 'all' ? rows.filter(r => !IN_VIEW.all(r) && hit(r)) : [];
    shown = [...shown, ...others];
    note.textContent = state.q.trim() ? `${shown.length} תוצאות` : `${shown.length} ברשימה`;
    if (!shown.length) {
      list.replaceChildren(el('div', { class: 'card' }, emptyState('search', state.q.trim() ? 'לא נמצא תלמיד כזה' : 'אין מי להציג כאן',
        state.q.trim() ? 'אפשר לנסות חלק מהשם, שם המשפחה בלבד, או את מספר הפנייה.' : null)));
      return;
    }
    const part = shown.slice(0, state.limit);
    list.replaceChildren(...[...part.map(rowNode), shown.length > part.length ? button(`הצג את כל ${shown.length}`, () => { state.limit = shown.length; drawList(); }, { variant: 'quiet' }) : null].filter(Boolean));
  }

  // ===== סימון =====
  function checkin(r) {
    setParams({ a: r.id });
    open = openCheckin(r, {
      onClose: () => { open = null; setParams({ a: null }); },
      onDone: async (row, info = {}) => {
        patch(row);
        if (!info.keepOpen) {
          const message = checkinMessage(row, info);
          if (info.undone || info.first === false) toast(message);
          else undoToast(message, async () => { const u = await api('POST', '/api/admissions/assembly/checkin', { id: row.id, undo: true }); patch(u.applicant); await reload(); }, { undoneMessage: `ההשתתפות של ${applicantName(row)} בוטלה` });
          if (state.q) { state.q = ''; search.value = ''; setParams({ q: null }); }
          if (desktop) search.focus();
        }
        draw();
        await reload();
      },
    });
  }

  // ===== העלאת סריקות =====
  async function bulkUpload(files) {
    const status = el('p', { class: 'admd-up-status', role: 'status' }, 'מתחיל…');
    const out = el('ul', { class: 'plain-list admd-up-list' });
    const d = dialog({ title: 'העלאת טופסי היכרות סרוקים', size: 'md', body: el('div', { class: 'admd-up' },
      el('p', { class: 'muted small' }, 'קובץ ששמו מתחיל במספר הפנייה של התלמיד (למשל "1042.pdf"), או שיש בו את שמו, משויך לבד. כל השאר מחכים ב"סריקות לא משויכות".'), status, out),
    actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
    const results = await uploadScans(files, { onProgress: (done, total, name) => { status.textContent = done < total ? `מעלה ${done + 1} מתוך ${total}: ${name}` : 'ההעלאה הסתיימה.'; } });
    const matched = results.filter(r => r.ok && r.applicantId).length;
    const waiting = results.filter(r => r.ok && !r.applicantId).length;
    const failed = results.filter(r => !r.ok).length;
    status.textContent = [`שויכו לבד: ${matched}`, waiting ? `מחכים לשיוך: ${waiting}` : null, failed ? `נכשלו: ${failed}` : null].filter(Boolean).join(' · ');
    out.replaceChildren(...results.map(r => el('li', { class: r.ok ? (r.applicantId ? 'admd-out-ok' : 'admd-out-dup') : 'admd-out-bad' },
      icon(r.ok ? (r.applicantId ? 'checkCircle' : 'clock') : 'alert', { size: 16 }),
      el('span', {}, el('bdi', {}, r.filename), ': ', r.ok ? (r.applicantId ? `שויך ל${r.name} (מס׳ ${r.no})${r.matched === 'name' ? ', לפי השם' : ', לפי המספר'}`
        : r.reason === 'ambiguous' ? 'כמה תלמידים מתאימים לשם הזה. מחכה לשיוך ביד.' : 'לא זוהה תלמיד. מחכה לשיוך ביד.') : r.error))));
    if (waiting) d.root.querySelector('.dialog-foot')?.prepend(button('לסריקות שמחכות לשיוך', () => { d.close(); tray.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, { variant: 'primary' }));
    await reload();
  }

  // ===== המגש: סריקות שעוד לא שויכו =====
  function trayItem(f) {
    const err = el('p', { class: 'field-error', role: 'alert' });
    const results = el('div', { class: 'admd-tray-results' });
    const pick = input({ type: 'search', placeholder: 'למי שייך? שם או מספר', 'aria-label': `שיוך הסריקה ${f.filename} לתלמיד`, autocomplete: 'off', value: guessFromFile(f.filename) });
    const assign = async r => {
      err.textContent = '';
      try { await api('POST', '/api/admissions/assembly/assign', { fileId: f.id, applicantId: r.id }); toast(`הסריקה שויכה ל${applicantName(r)}`); await reload(); }
      catch (error) { err.textContent = error.message; }
    };
    const suggest = () => {
      const text = pick.value.trim();
      if (!text) { results.replaceChildren(); return; }
      const hits = rows.filter(finder(text)).sort((a, b) => Number(!!b.accepted) - Number(!!a.accepted) || Number(!!a.introFile) - Number(!!b.introFile)).slice(0, 5);
      results.replaceChildren(...(hits.length ? hits.map(r => el('button', { type: 'button', class: 'admd-tray-hit', onclick: () => assign(r) },
        el('strong', {}, applicantName(r)), el('span', { class: 'muted small' }, [`מס׳ ${r.no}`, r.yeshiva, r.introFile ? 'כבר יש לו טופס סרוק (יוחלף)' : null].filter(Boolean).join(' · '))))
        : [el('span', { class: 'muted small' }, 'לא נמצא תלמיד כזה.')]));
    };
    pick.addEventListener('input', suggest);
    suggest();
    const isImage = String(f.mime).startsWith('image/');
    return el('div', { class: 'admd-tray-item' },
      el('a', { class: `admd-tray-thumb${isImage ? '' : ' is-file'}`, href: scanUrl(f.id), target: '_blank', rel: 'noopener', title: 'פתיחת הסריקה בלשונית חדשה', 'aria-label': `פתיחת הסריקה ${f.filename}` },
        isImage ? el('img', { src: scanUrl(f.id), alt: '', loading: 'lazy', decoding: 'async' }) : icon('file', { size: 28 })),
      el('div', { class: 'admd-tray-main' },
        el('div', { class: 'admd-tray-name' }, el('bdi', {}, f.filename), el('span', { class: 'muted small' }, ` ${fileSize(f.size)} · ${hebrewDateTime(f.createdAt)}`)),
        pick, results, err),
      el('button', { type: 'button', class: 'icon-btn admd-tray-del', 'aria-label': `מחיקת הסריקה ${f.filename}`, title: 'מחיקת הסריקה',
        onclick: async () => {
          err.textContent = '';
          try { await api('POST', '/api/admissions/assembly/scan/remove', { fileId: f.id }); toast('הסריקה נמחקה'); await reload(); } catch (error) { err.textContent = error.message; }
        } }, icon('trash', { size: 18 })));
  }
  function drawTray() {
    const files = data.tray ?? [];
    tray.hidden = !files.length;
    if (!files.length) { tray.replaceChildren(); return; }
    tray.replaceChildren(el('header', { class: 'card-head' }, el('h2', {}, `סריקות שמחכות לשיוך (${files.length})`)),
      el('div', { class: 'card-body admd-tray-body' }, el('p', { class: 'muted small' }, 'פותחים את הסריקה כדי לראות של מי היא, ובוחרים את התלמיד.'), files.map(trayItem)));
  }

  function draw() {
    drawCounters();
    drawList();
    // המגש לא מצויר מחדש בזמן שמקלידים בו
    if (!tray.contains(document.activeElement) || !(data.tray ?? []).length) drawTray();
    trayButton.hidden = !(data.tray ?? []).length;
    trayButton.querySelector('.btn-label').textContent = `סריקות שמחכות לשיוך (${(data.tray ?? []).length})`;
  }
  const trayButton = button('סריקות שמחכות לשיוך', () => tray.scrollIntoView({ behavior: 'smooth', block: 'start' }), { variant: 'quiet', iconName: 'inbox' });

  host.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'card-body' }, skeleton(6))));
  read(params);
  try { await load(); } catch (error) { host.replaceChildren(errorState(error, () => render(host, { params }))); return; }
  search.value = state.q;
  host.replaceChildren(el('div', { class: 'admd-door' },
    counters,
    el('div', { class: 'admd-door-top' }, el('div', { class: 'search admd-door-searchbox' }, icon('search'), search),
      el('div', { class: 'admd-door-actions' }, filePicker('העלאת סריקות', bulkUpload, { multiple: true, iconName: 'upload' }), trayButton)),
    chips, note, list, tray));
  draw();
  if (desktop) search.focus({ preventScroll: true });
  const openFromUrl = p => { const id = p.get('a'); if (!id || open) return; const r = rows.find(x => x.id === id); if (r) checkin(r); };
  openFromUrl(params);

  // רענון שקט כל חצי דקה (כמה אנשים מסמנים בדלת יחד): רק כשאין חלונית פתוחה ולא מקלידים
  const timer = setInterval(async () => {
    if (!host.isConnected) { clearInterval(timer); return; }
    if (document.hidden || document.querySelector('dialog[open]') || document.activeElement?.closest?.('input, textarea')) return;
    try {
      const before = JSON.stringify([data.counters, data.rows, data.tray]);
      await load();
      if (JSON.stringify([data.counters, data.rows, data.tray]) !== before) draw();
    } catch { /* ננסה שוב בפעם הבאה */ }
  }, 30_000);

  screen = { host, apply(p) {
    const before = { ...state };
    read(p);
    if (before.q !== state.q) search.value = state.q;
    if (before.q !== state.q || before.view !== state.view) { state.limit = PAGE; draw(); }
    if (!p.get('a') && open) open.close();
    openFromUrl(p);
  } };
}

/** אותו מסך עם כתובת אחרת (אחורה / קדימה): מתעדכן במקום */
export function update({ params }) {
  if (!screen?.host.isConnected) return false;
  screen.apply(params);
  return true;
}
