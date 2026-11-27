// הזנת ציונים מהירה למבחן: טבלה כמו באקסל.
// - מקלידים ציון ו־Enter (או חץ למטה) עובר לתלמיד הבא; Shift+Enter או חץ למעלה חוזר. Esc מחזיר את הערך השמור.
// - הדבקה מאקסל: עמודה אחת ממלאת מהשורה הנוכחית ומטה; שתי עמודות (שם או מספר תלמיד + ציון) מתאימות כל ציון לתלמיד שלו.
// - ייבוא מגיליון (xlsx או CSV): בחירת עמודות, תצוגה מקדימה, ואז הכל נכנס לטבלה ונשמר.
// - כל שינוי נשמר לבד (כמה ציונים בבקשה אחת). ציון לא תקין מסומן באדום ולא נשלח. אם השמירה נכשלה: "נסה שוב", ושום דבר לא הולך לאיבוד.
// השרת: POST /api/events/grade (src/events.mjs) בודק שוב כל ציון והרשאה.
import { el, api, icon, button, input, select, toast, dialog, emptyState, fileToDataUrl, hebrewDate, timeHM } from '../ui.mjs';
import { href, go } from '../nav.mjs';
import { ctx } from '../ctx.mjs';
import { nameMatches } from '../names.mjs';
import { parseGrade, planPaste, guessColumns, findStudent, gradeStats, pasteRows } from '../grades-core.mjs';

const SAVE_DELAY = 700;
const ATT = { present: 'נכח', late: 'איחר', absent: 'חסר' };

/** replaceChildren that skips null and false (replaceChildren itself would print them as text) */
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

/**
 * @param {HTMLElement} body
 * @param {object} data  התשובה של GET /api/event
 * @param {{ uploadScan: Function, bulkScans: Function, drawCounters?: Function }} deps
 */
export function gradesGrid(body, data, { uploadScan, bulkScans, drawCounters } = {}) {
  const ev = data.event;
  const max = ev.maxGrade ?? 100;
  const mine = data.invitees.filter(s => 'grade' in s);
  const hidden = data.invitees.length - mine.length;
  const byId = new Map(mine.map(s => [s.id, s]));
  const people = mine.map(s => ({ id: s.id, studentNo: s.studentNo, name: s.name }));

  // ----- מצב -----
  const dirty = new Map();          // studentId -> { grade?, note?, v }   (v = מספר הגרסה, כדי ששינוי בזמן שמירה לא ייבלע)
  const rowsBy = new Map();         // studentId -> { row, grade, note, status, err, scan }
  let version = 0, timer = null, saving = false, lastSaved = null, failed = null;
  let sort = 'name', onlyMissing = false, term = '';

  const status = el('div', { class: 'gg-save', 'aria-live': 'polite' });
  const stats = el('div', { class: 'gg-stats', 'aria-live': 'polite' });
  const list = el('div', { class: 'gg', role: 'table', 'aria-label': `ציונים: ${ev.title}` });
  const notice = el('div', { class: 'gg-notice', hidden: true, role: 'status' });

  function drawStatus() {
    const waiting = [...dirty.keys()].filter(id => !rowsBy.get(id)?.invalid).length;
    const invalid = [...rowsBy.values()].filter(r => r.invalid).length;
    status.className = `gg-save${failed ? ' is-err' : saving || waiting ? ' is-busy' : ''}`;
    put(status, ...(failed
      ? [icon('alert', { size: 16 }), el('span', {}, `לא נשמר: ${failed}`), button('נסה שוב', () => { failed = null; flush(); }, { size: 'sm', variant: 'quiet', iconName: 'refresh' })]
      : saving || waiting ? [icon('clock', { size: 16 }), el('span', {}, 'שומר…')]
        : [icon('checkCircle', { size: 16 }), el('span', {}, lastSaved ? `כל השינויים נשמרו (${timeHM(lastSaved)})` : 'כל ציון נשמר לבד')]),
    invalid ? el('span', { class: 'gg-invalid-count' }, `${invalid} ציונים לא תקינים (מסומנים באדום) לא נשמרו`) : null);
  }
  function drawStats() {
    const values = mine.map(s => { const r = rowsBy.get(s.id); if (r && !r.invalid && dirty.has(s.id) && 'grade' in dirty.get(s.id)) return dirty.get(s.id).grade; return s.grade; });
    const st = gradeStats(values, max);
    put(stats, 
      el('span', {}, el('strong', {}, String(st.count)), ` נבדקו מתוך ${mine.length}`),
      st.count ? el('span', {}, 'ממוצע ', el('strong', {}, String(st.avg)), max !== 100 ? ` מתוך ${max} (${st.pct}%)` : '') : null,
      st.count ? el('span', {}, 'נמוך ', el('strong', {}, String(st.min)), ' · גבוה ', el('strong', {}, String(st.max))) : null);
  }

  // ----- שמירה -----
  const schedule = () => { clearTimeout(timer); timer = setTimeout(flush, SAVE_DELAY); drawStatus(); };
  async function flush() {
    clearTimeout(timer);
    if (saving) { timer = setTimeout(flush, 300); return; }
    const batch = [...dirty.entries()].filter(([id]) => !rowsBy.get(id)?.invalid);
    if (!batch.length) { drawStatus(); return; }
    saving = true; failed = null; drawStatus();
    for (const [id] of batch) mark(id, 'busy');
    try {
      const r = await api('POST', '/api/events/grade', { id: ev.id, grades: batch.map(([studentId, d]) => ({ studentId, ...('grade' in d ? { grade: d.grade } : {}), ...('note' in d ? { note: d.note } : {}) })) });
      const saved = new Map((r.saved ?? []).map(x => [x.studentId, x]));
      for (const [id, d] of batch) {
        const s = byId.get(id);
        const back = saved.get(id);
        if (back) { s.grade = back.grade; s.gradeNote = back.note; } else { if ('grade' in d) s.grade = d.grade; if ('note' in d) s.gradeNote = d.note; }
        if (dirty.get(id)?.v === d.v) { dirty.delete(id); mark(id, 'ok'); } else mark(id, 'busy');
      }
      lastSaved = new Date();
      if (r.counts) ev.counts = r.counts;
      drawCounters?.();
    } catch (err) {
      failed = err.message;
      for (const [id] of batch) mark(id, 'err', err.message);
      // אין חיבור: ננסה שוב לבד כשהחיבור יחזור
      if (err.offline) addEventListener('online', () => { if (dirty.size) { failed = null; flush(); } }, { once: true });
    } finally {
      saving = false; drawStatus(); drawStats();
      if ([...dirty.keys()].some(id => !rowsBy.get(id)?.invalid) && !failed) schedule();
    }
  }
  function mark(id, state, message = '') {
    const r = rowsBy.get(id);
    if (!r) return;
    r.status.className = `gg-st gg-st-${state}`;
    r.status.replaceChildren(state === 'ok' ? icon('check', { size: 16 }) : state === 'busy' ? icon('clock', { size: 14 }) : state === 'err' ? icon('alert', { size: 16 }) : '');
    r.status.title = state === 'ok' ? 'נשמר' : state === 'busy' ? 'שומר…' : state === 'err' ? `לא נשמר: ${message}` : '';
    r.row.classList.toggle('is-saved', state === 'ok');
    if (state === 'ok') setTimeout(() => r.row.classList.remove('is-saved'), 900);
  }
  /** ערך חדש לשדה ציון (מהקלדה, הדבקה או ייבוא): בדיקה, סימון, ותזמון שמירה */
  function setGrade(id, raw, { fromInput = false } = {}) {
    const r = rowsBy.get(id); const s = byId.get(id);
    if (!r || !s) return false;
    if (!fromInput) r.grade.value = String(raw ?? '').trim();
    const { value, error } = parseGrade(r.grade.value, max);
    r.invalid = !!error;
    r.grade.classList.toggle('is-invalid', !!error);
    if (error) r.grade.setAttribute('aria-invalid', 'true'); else r.grade.removeAttribute('aria-invalid');   // the CSS marks any [aria-invalid] in red
    r.err.textContent = error ?? '';
    r.err.hidden = !error;
    if (error) { mark(id, 'err', error); drawStatus(); return false; }
    const same = (s.grade ?? null) === value && !(dirty.get(id) && 'note' in dirty.get(id));
    if (same && !dirty.has(id)) { mark(id, ''); drawStatus(); drawStats(); return true; }
    dirty.set(id, { ...(dirty.get(id) ?? {}), grade: value, v: ++version });
    mark(id, 'busy'); drawStats(); schedule();
    return true;
  }
  function setNote(id, text) {
    const s = byId.get(id);
    const value = String(text ?? '').trim();
    if ((s.gradeNote ?? '') === value && !dirty.has(id)) return;
    dirty.set(id, { ...(dirty.get(id) ?? {}), note: value, v: ++version });
    mark(id, 'busy'); schedule();
  }

  // ----- שורות -----
  const visible = () => [...list.querySelectorAll('.gg-row:not([hidden])')].map(r => r.dataset.id);
  function focusRow(id, field = 'grade') { const r = rowsBy.get(id); if (!r) return; const node = field === 'note' ? r.note : r.grade; node.focus(); node.select?.(); }
  function moveFrom(id, d, field) {
    const order = visible();
    const next = order[order.indexOf(id) + d];
    if (next) focusRow(next, field);
    else if (d > 0) flush();         // אחרי התלמיד האחרון: שומרים מיד
  }
  function drawScan(s) {
    const r = rowsBy.get(s.id);
    if (!r) return;
    const picker = el('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png,image/webp', hidden: true, 'aria-label': `סריקה של ${s.name}`, onchange: async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try { s.documentId = await uploadScan(ev.id, s.id, file); toast(`הסריקה של ${s.name} נשמרה בתיק האישי`); drawScan(s); } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
    } });
    const quiet = (label, onClick, ic, aria) => { const b = button(label, onClick, { variant: 'quiet', size: 'sm', iconName: ic, ariaLabel: aria, title: aria }); b.tabIndex = -1; return b; };
    put(r.scan, picker, s.documentId
      ? el('span', { class: 'gr-scan' }, el('a', { class: 'btn btn-quiet btn-sm', tabindex: '-1', href: `/api/document?id=${encodeURIComponent(s.documentId)}`, target: '_blank', rel: 'noopener', title: 'המבחן הסרוק (בתיק האישי)' }, icon('file', { size: 16 }), el('span', { class: 'btn-label' }, 'סריקה')),
        data.canUpload ? quiet('', () => picker.click(), 'refresh', `החלפת הסריקה של ${s.name}`) : null)
      : data.canUpload ? quiet('', () => picker.click(), 'upload', `העלאת הסריקה של ${s.name}`) : null);
  }
  mine.forEach((s, i) => {
    const grade = input({ type: 'text', inputmode: 'decimal', autocomplete: 'off', value: s.grade ?? '', class: 'input gg-grade', 'aria-label': `ציון: ${s.name}`, enterkeyhint: 'next' });
    const note = input({ value: s.gradeNote ?? '', maxlength: 500, placeholder: 'הערה', class: 'input gg-note', 'aria-label': `הערה לציון: ${s.name}`, autocomplete: 'off' });
    const err = el('span', { class: 'gg-err', hidden: true });
    const st = el('span', { class: 'gg-st', 'aria-hidden': 'true' });
    const scan = el('div', { class: 'gg-scan' });
    const sub = [s.group, s.studentNo ? `מס׳ ${s.studentNo}` : null, s.attendance ? ATT[s.attendance] : null].filter(Boolean).join(' · ');
    const row = el('div', { class: 'gg-row', role: 'row', 'data-id': s.id },
      el('span', { class: 'gg-i', 'aria-hidden': 'true' }, String(i + 1)),
      el('div', { class: 'gg-who', role: 'rowheader' }, el('a', { href: href(`/student/${encodeURIComponent(s.id)}`), tabindex: '-1' }, s.name), sub ? el('span', { class: 'muted' }, sub) : null),
      el('div', { class: 'gg-grade-wrap', role: 'cell' }, grade, el('span', { class: 'muted gg-max' }, `מתוך ${max}`), err),
      el('div', { class: 'gg-note-wrap', role: 'cell' }, note),
      scan, st);
    rowsBy.set(s.id, { row, grade, note, status: st, err, scan, invalid: false });
    grade.addEventListener('input', () => setGrade(s.id, null, { fromInput: true }));
    grade.addEventListener('focus', () => grade.select());
    grade.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); moveFrom(s.id, e.shiftKey && e.key === 'Enter' ? -1 : 1, 'grade'); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveFrom(s.id, -1, 'grade'); }
      else if (e.key === 'Escape') { e.preventDefault(); const d = dirty.get(s.id); if (d) { delete d.grade; if (!('note' in d)) dirty.delete(s.id); } grade.value = s.grade ?? ''; setGrade(s.id, null, { fromInput: true }); }
    });
    grade.addEventListener('paste', e => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!/[\t\n]/.test(text.trim())) return;                        // ערך אחד: הדבקה רגילה
      e.preventDefault();
      applyPaste(text, s.id);
    });
    note.addEventListener('input', () => setNote(s.id, note.value));
    note.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); moveFrom(s.id, e.shiftKey ? -1 : 1, 'note'); } });
    list.append(row);
    drawScan(s);
  });

  function applyPaste(text, atId) {
    const order = visible();
    const plan = planPaste(text, order, Math.max(0, order.indexOf(atId)), people);
    let ok = 0, bad = 0;
    for (const it of plan.items) { if (setGrade(it.studentId, it.raw)) ok++; else bad++; }
    const parts = [`הודבקו ${ok} ציונים`, bad ? `${bad} לא תקינים (מסומנים באדום)` : null, plan.unmatched.length ? `${plan.unmatched.length} שורות לא הותאמו לתלמיד` : null].filter(Boolean);
    showNotice(parts.join(' · '), plan.unmatched);
    flush();
  }
  function showNotice(text, unmatched = []) {
    notice.hidden = false;
    put(notice, icon(unmatched.length ? 'alert' : 'info', { size: 16 }), el('span', {}, text),
      unmatched.length ? el('details', {}, el('summary', {}, 'מה לא הותאם'), el('ul', {}, unmatched.slice(0, 40).map(u => el('li', { dir: 'auto' }, u)))) : null,
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'סגירת ההודעה', onclick: () => { notice.hidden = true; } }, icon('x', { size: 16 })));
  }

  // ----- סינון ומיון -----
  function arrange() {
    const t = term.trim();
    const cmp = {
      name: (a, b) => String(a.name).localeCompare(String(b.name), 'he'),
      missing: (a, b) => (a.grade == null ? 0 : 1) - (b.grade == null ? 0 : 1) || String(a.name).localeCompare(String(b.name), 'he'),
      high: (a, b) => (b.grade ?? -1) - (a.grade ?? -1) || String(a.name).localeCompare(String(b.name), 'he'),
      low: (a, b) => (a.grade ?? 1e9) - (b.grade ?? 1e9) || String(a.name).localeCompare(String(b.name), 'he'),
    }[sort];
    const ordered = [...mine].sort(cmp);
    let shown = 0;
    ordered.forEach(s => {
      const r = rowsBy.get(s.id);
      const show = (!t || nameMatches(s.name, t) || String(s.studentNo ?? '').includes(t)) && (!onlyMissing || s.grade == null || dirty.has(s.id));
      r.row.hidden = !show;
      if (show) r.row.querySelector('.gg-i').textContent = String(++shown);
      list.append(r.row);
    });
    empty.hidden = shown > 0;
  }
  const empty = el('p', { class: 'muted', hidden: true, style: { margin: '6px 0' } }, 'אין תלמידים שמתאימים לחיפוש.');
  const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', placeholder: 'חיפוש תלמיד…', 'aria-label': 'חיפוש תלמיד ברשימת הציונים', oninput: e => { term = e.target.value; arrange(); } }));
  const sortSel = select([['name', 'לפי שם'], ['missing', 'בלי ציון קודם'], ['high', 'ציון: מהגבוה'], ['low', 'ציון: מהנמוך']], { value: sort, 'aria-label': 'סדר הרשימה', onchange: e => { sort = e.target.value; arrange(); } });
  const missingBtn = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => { onlyMissing = !onlyMissing; missingBtn.setAttribute('aria-pressed', String(onlyMissing)); arrange(); } }, 'רק בלי ציון');

  // ----- ייבוא מגיליון -----
  const sheetInput = el('input', { type: 'file', hidden: true, accept: '.xlsx,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'aria-label': 'בחירת גיליון ציונים',
    onchange: async e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) await importSheet(file); } });
  async function importSheet(file) {
    if (file.size > 8_000_000) { toast('הקובץ גדול מדי (עד 8MB)', { kind: 'error' }); return; }
    let rows;
    try { rows = (await api('POST', '/api/grades/sheet', { dataUrl: await fileToDataUrl(file), fileName: file.name })).rows; } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); return; }
    openImport(rows, file.name);
  }
  /** תצוגה מקדימה של ייבוא (גם מגיליון וגם מטקסט שהודבק בחלונית): בחירת עמודות, מי הותאם, ומה ישתנה */
  function openImport(rows, sourceName) {
    const width = Math.max(...rows.map(r => r.length));
    const guess = guessColumns(rows, people);
    const colName = i => { const h = guess.header ? rows[0][i] : ''; return `עמודה ${i + 1}${h ? `: ${String(h).slice(0, 24)}` : ''}`; };
    const cols = Array.from({ length: width }, (_, i) => [String(i), colName(i)]);
    const whoSel = select(cols, { value: String(Math.max(0, guess.who)), 'aria-label': 'העמודה של שם או מספר התלמיד' });
    const gradeSel = select(cols, { value: String(Math.max(0, guess.grade)), 'aria-label': 'העמודה של הציון' });
    const headerBox = el('input', { type: 'checkbox', checked: guess.header });
    const overwrite = el('input', { type: 'checkbox', checked: true });
    const out = el('div', { class: 'gg-import-preview' });
    let plan = [];
    const compute = () => {
      const w = Number(whoSel.value), g = Number(gradeSel.value);
      const body = headerBox.checked ? rows.slice(1) : rows;
      plan = []; const unmatched = []; const invalid = [];
      for (const r of body) {
        if (!r.some(Boolean)) continue;
        const id = findStudent(r[w], people);
        if (!id) { unmatched.push(r[w] || r.join(' ')); continue; }
        const p = parseGrade(r[g], max);
        if (p.error) { invalid.push(`${byId.get(id).name}: ${r[g] ?? ''}`); continue; }
        plan.push({ id, raw: r[g] ?? '', value: p.value });
      }
      const changes = plan.filter(p => byId.get(p.id).grade != null && byId.get(p.id).grade !== p.value).length;
      const fresh = plan.filter(p => byId.get(p.id).grade == null && p.value != null).length;
      put(out, 
        el('p', { style: { margin: 0 } }, el('strong', {}, String(plan.length)), ' תלמידים הותאמו', fresh ? ` · ${fresh} ציונים חדשים` : '', changes ? ` · ${changes} ציונים קיימים ישתנו` : ''),
        unmatched.length ? el('details', {}, el('summary', {}, `${unmatched.length} שורות לא הותאמו לתלמיד במבחן`), el('ul', {}, unmatched.slice(0, 60).map(u => el('li', { dir: 'auto' }, u)))) : null,
        invalid.length ? el('details', {}, el('summary', {}, `${invalid.length} ציונים לא תקינים (לא ייובאו)`), el('ul', {}, invalid.slice(0, 60).map(u => el('li', { dir: 'auto' }, u)))) : null,
        changes ? el('label', { class: 'check' }, overwrite, `לעדכן גם ${changes} ציונים שכבר נרשמו`) : null);
    };
    for (const n of [whoSel, gradeSel, headerBox]) n.addEventListener('change', compute);
    compute();
    const d = dialog({ title: `ייבוא ציונים${sourceName ? ` מ־${sourceName}` : ''}`, size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'בחרו באיזו עמודה התלמיד (שם או מספר תלמיד) ובאיזו הציון. ההתאמה לפי השם עובדת גם עם קיצורים ובכל סדר (משפחה ופרטי).'),
      el('div', { class: 'gg-import-cols' }, el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'תלמיד'), whoSel), el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'ציון'), gradeSel)),
      el('label', { class: 'check' }, headerBox, 'השורה הראשונה היא כותרת'),
      out),
    actions: [button('ייבוא לטבלה', () => {
      let n = 0;
      for (const p of plan) { if (!overwrite.checked && byId.get(p.id).grade != null) continue; if (setGrade(p.id, p.raw)) n++; }
      d.close(); flush();
      showNotice(`יובאו ${n} ציונים. הם נשמרים עכשיו.`);
    }, { variant: 'primary', iconName: 'upload' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  /** הדבקה בחלונית (לטלפון ולמי שמעדיף): טקסט עם שם וציון בכל שורה */
  function openPasteBox() {
    const box = el('textarea', { class: 'input', rows: 8, dir: 'auto', placeholder: 'כהן משה\t95\nלוי יוסף\t88\n…', 'aria-label': 'שורות להדבקה: שם או מספר תלמיד, ואחריו ציון' });
    const d = dialog({ title: 'הדבקת ציונים', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'מדביקים שתי עמודות מאקסל (שם או מספר תלמיד, וציון), או שורות של "שם ציון". אחר כך בודקים את ההתאמה.'), box),
    actions: [button('המשך', () => {
      const rows = pasteRows(box.value).map(r => (r.length > 1 ? r : (m => (m ? [m[1].trim(), m[2]] : r))(/^(.*?)[\s,;:]+(\d+(?:[.,]\d+)?)\s*$/.exec(r[0] ?? ''))));
      if (!rows.length) { box.focus(); return; }
      d.close(); openImport(rows, null);
    }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
    box.focus();
  }

  // ----- הסריקות של כל המבחן -----
  const bulkInput = el('input', { type: 'file', multiple: true, accept: 'application/pdf,image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'בחירת סריקות',
    onchange: e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) bulkScans(ev, files, byId, () => { for (const s of mine) drawScan(s); }); } });

  // לפני סגירת הדף עם שינוי שעוד לא נשמר: הדפדפן שואל
  const guard = e => { if (!body.isConnected) { removeEventListener('beforeunload', guard); return; } if ([...dirty.keys()].some(id => !rowsBy.get(id)?.invalid)) { flush(); e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', guard);

  const canManage = data.canManage;
  const parentsBox = canManage ? el('label', { class: 'check gg-parents', title: 'האם הציונים של המבחן הזה מוצגים להורים באזור האישי' },
    el('input', { type: 'checkbox', checked: ev.gradesToParents !== false, onchange: async e => {
      const on = e.target.checked;
      try { await api('POST', '/api/events/save', { id: ev.id, gradesToParents: on }); ev.gradesToParents = on; toast(on ? 'הציונים יוצגו להורים באזור האישי' : 'הציונים לא יוצגו להורים'); }
      catch (err) { e.target.checked = !on; toast(err.message, { kind: 'error' }); }
    } }), 'מוצג להורים באזור האישי') : el('span', { class: 'muted gg-parents' }, icon(ev.gradesToParents === false ? 'lock' : 'eye', { size: 14 }), ev.gradesToParents === false ? ' לא מוצג להורים' : ' מוצג להורים באזור האישי');

  const summary = el('textarea', { class: 'input', rows: 2, maxlength: 2000, 'aria-label': 'הערה כללית על המבחן', placeholder: 'למשל: החומר שנבחן, רמת המבחן, מה לחזק' });
  summary.value = ev.summary ?? '';
  const saveSummary = button('שמירה', async () => { try { await api('POST', '/api/events/save', { id: ev.id, summary: summary.value }); ev.summary = summary.value; toast('ההערה הכללית נשמרה'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { size: 'sm' });

  arrange(); drawStatus(); drawStats();
  body.append(
    el('section', { class: 'card gg-card' },
      el('header', { class: 'card-head' }, el('h2', {}, 'הזנת ציונים'),
        el('div', { class: 'card-actions' },
          button('ייבוא מגיליון', () => sheetInput.click(), { iconName: 'upload', size: 'sm', title: 'קובץ אקסל (xlsx) או CSV עם עמודת שם או מספר תלמיד ועמודת ציון' }),
          button('הדבקה', () => openPasteBox(), { iconName: 'copy', size: 'sm', variant: 'quiet', title: 'הדבקת שמות וציונים מטקסט או מאקסל' }),
          data.canUpload ? button('סריקות (כמה קבצים)', () => bulkInput.click(), { iconName: 'file', size: 'sm', variant: 'quiet' }) : null, sheetInput, bulkInput)),
      el('div', { class: 'card-body gg-body' },
        el('p', { class: 'field-hint', style: { margin: 0 } }, 'מקלידים ציון ו־Enter עובר לתלמיד הבא. אפשר להדביק עמודה שלמה מאקסל לתוך השדה הראשון, או שתי עמודות (שם או מספר תלמיד, וציון). הכל נשמר לבד.'),
        hidden ? el('p', { class: 'field-hint', style: { margin: 0 } }, icon('info', { size: 14 }), ` ${hidden} מהמוזמנים אינם בקבוצות שלך, ולכן הציונים שלהם לא מוצגים כאן.`) : null,
        el('div', { class: 'gg-bar' }, stats, status),
        el('div', { class: 'toolbar gg-tools' }, search, sortSel, missingBtn, parentsBox),
        notice,
        mine.length ? el('div', { class: 'gg-wrap' },
          el('div', { class: 'gg-head', 'aria-hidden': 'true' }, el('span', {}, '#'), el('span', {}, 'תלמיד'), el('span', {}, `ציון (מתוך ${max})`), el('span', {}, 'הערה'), el('span', {}, 'סריקה'), el('span', {})),
          list, empty) : emptyState('users', 'אין תלמידים להצגה', null))),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הערה כללית על המבחן')), el('div', { class: 'card-body', style: { display: 'grid', gap: '8px' } }, summary, el('div', {}, saveSummary))));
  // מגיעים לטבלה כדי להקליד: המיקוד בשדה הראשון שעוד אין בו ציון (רק במחשב, כדי שהמקלדת לא תקפוץ בטלפון)
  // (only when that row is already on the screen: the page never jumps down by itself)
  if (matchMedia('(pointer: fine)').matches) requestAnimationFrame(() => requestAnimationFrame(() => {
    const first = mine.find(s => s.grade == null) ?? mine[0];
    const node = first && rowsBy.get(first.id)?.grade;
    if (!node || ctx.refreshing || !node.isConnected) return;
    const r = node.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= innerHeight) { node.focus({ preventScroll: true }); node.select(); }
  }));
}

/**
 * מכרטיס התלמיד: הזנת ציונים לתלמיד אחד בכל המבחנים שלו, ומעבר לטבלה של מבחן שלם (לכל התלמידים).
 * מי שמנהל אירועים יכול גם להוסיף את התלמיד למבחן שהוא לא מוזמן אליו (למשל מבחן חוזר).
 * @param {{ studentId: string, name: string, events: object[], onChange?: Function }} opts
 */
export async function openStudentGrades({ studentId, name, events, onChange }) {
  const exams = events.filter(e => e.kind === 'exam' && !e.cancelled);
  const host = el('div', { class: 'sg-list' });
  let changed = false;
  const drawRows = () => host.replaceChildren(...(exams.length ? exams.map(e => {
    const max = e.maxGrade ?? 100;
    const st = el('span', { class: 'gg-st', 'aria-live': 'polite' });
    const err = el('span', { class: 'gg-err', hidden: true });
    let timer = null;
    const grade = input({ type: 'text', inputmode: 'decimal', autocomplete: 'off', value: e.grade ?? '', class: 'input gg-grade', 'aria-label': `ציון ב${e.title}` });
    const note = input({ value: e.gradeNote ?? '', maxlength: 500, placeholder: 'הערה', class: 'input gg-note', 'aria-label': `הערה לציון ב${e.title}` });
    const save = async () => {
      const p = parseGrade(grade.value, max);
      grade.classList.toggle('is-invalid', !!p.error); err.textContent = p.error ?? ''; err.hidden = !p.error;
      if (p.error) return;
      st.className = 'gg-st gg-st-busy'; st.replaceChildren(icon('clock', { size: 14 }));
      try {
        await api('POST', '/api/events/grade', { id: e.id, studentId, grade: p.value, note: note.value });
        e.grade = p.value; e.gradeNote = note.value.trim() || null; changed = true;
        st.className = 'gg-st gg-st-ok'; st.replaceChildren(icon('check', { size: 16 })); st.title = 'נשמר';
      } catch (ex) { st.className = 'gg-st gg-st-err'; st.replaceChildren(icon('alert', { size: 16 })); err.textContent = ex.message; err.hidden = false; }
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(save, SAVE_DELAY); };
    grade.addEventListener('input', later); note.addEventListener('input', later);
    // round 15: a visible way to cancel a grade (an empty field did it too, but nobody guessed that)
    const clear = button('', () => { grade.value = ''; note.value = ''; clearTimeout(timer); save(); }, { size: 'sm', variant: 'quiet', iconName: 'trash', ariaLabel: `מחיקת הציון ב${e.title}`, title: 'מחיקת הציון' });
    grade.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(timer); save(); const all = [...host.querySelectorAll('.gg-grade')]; all[all.indexOf(grade) + 1]?.focus(); } });
    return el('div', { class: 'sg-row' },
      el('div', { class: 'gg-who' }, el('strong', {}, e.title), el('span', { class: 'muted' }, hebrewDate(e.date, { style: 'short' }))),
      el('div', { class: 'gg-grade-wrap' }, grade, el('span', { class: 'muted gg-max' }, `מתוך ${max}`), clear, err), note, st,
      el('a', { class: 'btn btn-quiet btn-sm', href: href(`/events/${encodeURIComponent(e.id)}/grades`), title: 'כל התלמידים במבחן הזה', onclick: () => d.close() }, icon('table', { size: 16 }), el('span', { class: 'btn-label' }, 'כל המבחן')));
  }) : [el('p', { class: 'muted', style: { margin: 0 } }, 'התלמיד לא הוזמן עדיין לאף מבחן.')]));
  drawRows();
  // הוספה למבחן אחר (מבחן חוזר, תלמיד שנוסף): רק למי שמנהל אירועים
  let addRow = null;
  if (ctx.can('events.manage')) {
    try {
      const all = (await api('GET', '/api/events?kind=exam')).events.filter(x => !x.cancelled && !exams.some(e => e.id === x.id)).slice(0, 40);
      if (all.length) {
        const pick = select([['', 'הוספה למבחן נוסף…'], ...all.map(x => [x.id, `${x.title} · ${hebrewDate(x.date, { style: 'short' })}`])], { 'aria-label': 'הוספת התלמיד למבחן נוסף' });
        addRow = el('div', { class: 'toolbar' }, pick, button('הוספה', async () => {
          const x = all.find(y => y.id === pick.value);
          if (!x) { pick.focus(); return; }
          try {
            await api('POST', '/api/events/invitees', { id: x.id, add: [studentId] });
            exams.unshift({ id: x.id, kind: 'exam', title: x.title, date: x.date, maxGrade: x.maxGrade, grade: null, gradeNote: null });
            pick.querySelector(`option[value="${CSS.escape(x.id)}"]`)?.remove(); pick.value = '';
            changed = true; drawRows(); host.querySelector('.gg-grade')?.focus();
          } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { size: 'sm', iconName: 'plus' }));
      }
    } catch { /* בלי רשימת המבחנים: רק המבחנים של התלמיד */ }
  }
  const d = dialog({ title: `הזנת ציונים: ${name}`, size: 'lg', onClose: () => { if (changed) onChange?.(); }, body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'כל ציון נשמר לבד. מחיקת ציון: הפח שליד הציון (או מחיקת המספר). להזנה לכל התלמידים במבחן: "כל המבחן".'), host, addRow),
  actions: [button('סגירה', () => d.close(), { variant: 'primary' }), ctx.can('events.manage') ? button('מבחן חדש', () => { d.close(); go('/events/new', { kind: 'exam' }); }, { variant: 'quiet', iconName: 'plus' }) : null].filter(Boolean) });
  host.querySelector('.gg-grade')?.focus();
}
