// העלאת מסמכים לפי מספר מזהה: בוחרים תיקייה (או הרבה קבצים), וכל קובץ שבשם שלו מופיע מספר מזהה של תלמיד
// (באותיות קטנות או גדולות, גם עם מקף, נקודה או תווים נוספים מסביב, למשל "scan_oy-0123.pdf") נכנס למסמכים של אותו תלמיד.
// קבצים שלא הצלחנו לשייך נשארים בצד, ואפשר לשייך אותם ידנית לפני ההעלאה או אחריה.
import { el, api, load, button, field, input, select, toast, icon, fileToDataUrl, fileSize, invalidateData } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { href } from '../nav.mjs';
import { studentNoTag } from './student-records.mjs';

/** מחליף את התוכן; רכיב שאינו קיים (null) פשוט לא מוצג */
const fill = (host, ...kids) => host.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ''));

const TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', txt: 'text/plain', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const MAX = 15_000_000;
const SKIP = /^(\.|~\$|thumbs\.db$|desktop\.ini$)/i;
const mimeOf = file => TYPES[String(file.name).split('.').pop().toLowerCase()] ?? (Object.values(TYPES).includes(file.type) ? file.type : null);
const titleOf = name => String(name).split('/').pop().replace(/\.[a-z0-9]{1,6}$/i, '').replace(/_/g, ' ').trim().slice(0, 160) || 'מסמך';

export function render() {
  return screen('העלאת מסמכים', async () => {
    const allowed = ctx.can('students.edit') && (ctx.can('documents.external') || ctx.can('documents.internal'));
    const back = el('a', { href: href('/students'), class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'חזרה למסד התלמידים');
    if (!allowed) return el('div', { class: 'page' }, back, el('div', { class: 'card' }, el('div', { class: 'empty' }, icon('lock', { size: 36 }), el('h3', {}, 'אין לך הרשאה להעלות מסמכים'))));
    const meta = await api('POST', '/api/students/match-files', { names: [] });
    const students = (await load('/api/students')).students;
    const byId = new Map(students.map(s => [s.id, s]));
    const optionText = s => `${s.name}${s.studentNo ? ` · ${s.studentNo}` : ''}${s.group ? ` · ${s.group}` : ''}`;
    const byText = new Map(students.map(s => [optionText(s), s]));
    const list = el('datalist', { id: 'docs-students' }, students.map(s => el('option', { value: optionText(s) })));

    const visibility = select([...(meta.canInternal ? [['internal', 'פנימי (לצוות בלבד)']] : []), ...(meta.canExternal ? [['external', 'חיצוני (מוצג להורים באזור האישי)']] : [])], { 'aria-label': 'סיווג המסמכים' });
    const category = select(meta.categories.map(c => [c, c]), { value: 'אחר', 'aria-label': 'קטגוריה' });

    /** @type {{ file: File, name: string, studentId: string|null, auto: boolean, reason?: string, candidates?: any[], state: 'ready'|'skip'|'uploading'|'done'|'error', error?: string }[]} */
    let items = [];
    const summary = el('div', { 'aria-live': 'polite' });
    const host = el('div', {});
    const progress = el('div', { hidden: true, class: 'import-progress' });

    async function choose(files) {
      const picked = [...files].filter(f => !SKIP.test(f.name));
      if (!picked.length) return;
      const names = picked.map(f => f.webkitRelativePath || f.name);
      try {
        const r = await api('POST', '/api/students/match-files', { names });
        items = picked.map((file, i) => {
          const m = r.matches[i];
          const bad = !mimeOf(file) ? 'סוג קובץ שלא נתמך (PDF, תמונה, Word או טקסט)' : file.size > MAX ? 'גדול מ־15MB' : null;
          return { file, name: names[i], studentId: m.student?.id ?? null, auto: !!m.student, reason: m.reason, candidates: m.candidates ?? [], state: bad ? 'skip' : 'ready', error: bad };
        });
        draw();
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }

    const folderInput = el('input', { type: 'file', webkitdirectory: '', multiple: true, hidden: true, 'aria-label': 'בחירת תיקייה', onchange: e => { choose(e.target.files); e.target.value = ''; } });
    const filesInput = el('input', { type: 'file', multiple: true, hidden: true, accept: Object.keys(TYPES).map(x => `.${x}`).join(','), 'aria-label': 'בחירת קבצים', onchange: e => { choose(e.target.files); e.target.value = ''; } });
    const drop = el('div', { class: 'drop-zone', tabindex: '0', role: 'button', 'aria-label': 'בחירת קבצים, או גרירה לכאן', onclick: () => filesInput.click(),
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); filesInput.click(); } } },
    icon('paperclip', { size: 30 }), el('strong', {}, 'גרירת קבצים או תיקייה לכאן'), el('span', { class: 'muted' }, 'או בחירה בכפתורים'));
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
    drop.addEventListener('drop', async e => {
      e.preventDefault();
      // תיקייה שנגררה: קוראים את כל הקבצים שבתוכה (גם בתתי־תיקיות)
      const entries = [...(e.dataTransfer.items ?? [])].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
      if (!entries.some(x => x.isDirectory)) { choose(e.dataTransfer.files); return; }
      const out = [];
      const walk = async (entry, path) => {
        if (entry.isFile) { const f = await new Promise(res => entry.file(res, () => res(null))); if (f) { Object.defineProperty(f, 'webkitRelativePath', { value: `${path}${f.name}` }); out.push(f); } return; }
        const reader = entry.createReader();
        for (;;) { const batch = await new Promise(res => reader.readEntries(res, () => res([]))); if (!batch.length) break; for (const x of batch) await walk(x, `${path}${entry.name}/`); }
      };
      for (const x of entries) await walk(x, '');
      choose(out);
    });

    function rowFor(it) {
      const s = it.studentId ? byId.get(it.studentId) : null;
      const status = it.state === 'done' ? el('span', { class: 'pill pill-present' }, 'הועלה') : it.state === 'error' ? el('span', { class: 'pill pill-absent', title: it.error }, 'נכשל')
        : it.state === 'uploading' ? el('span', { class: 'pill pill-approved' }, 'מעלה…') : it.state === 'skip' ? el('span', { class: 'pill pill-none', title: it.error }, 'לא יועלה') : null;
      let who;
      if (it.state === 'done') who = s ? el('span', {}, s.name, ' ', studentNoTag(s.studentNo)) : '';
      else if (it.state === 'skip') who = '';
      else {
        const box = input({ list: 'docs-students', value: s ? optionText(s) : '', placeholder: it.reason === 'ambiguous' ? 'כמה תלמידים מתאימים. בחירה…' : 'שיוך לתלמיד…', 'aria-label': `שיוך ${it.name} לתלמיד`, class: 'input assign-input',
          onchange: e => { const hit = byText.get(e.target.value); it.studentId = hit?.id ?? null; it.auto = false; if (!hit && e.target.value) toast('בוחרים תלמיד מהרשימה שנפתחת', { kind: 'error' }); drawSummary(); e.target.closest('tr')?.classList.toggle('row-unmatched', !it.studentId); } });
        who = el('div', { class: 'assign-cell' }, box, it.candidates?.length > 1 ? el('div', { class: 'muted' }, `מתאימים: ${it.candidates.map(c => c.studentNo).join(', ')}`) : null);
      }
      return el('tr', { class: !it.studentId && it.state !== 'skip' ? 'row-unmatched' : '' },
        el('th', { scope: 'row', class: 'file-cell' }, el('span', { dir: 'auto' }, it.name), el('div', { class: 'muted' }, fileSize(it.file.size), it.error && it.state === 'skip' ? ` · ${it.error}` : '')),
        el('td', {}, who), el('td', {}, it.auto && it.state !== 'done' ? el('span', { class: 'tag' }, 'לפי המספר') : null, status, it.state === 'error' ? el('div', { class: 'row-error' }, it.error) : null));
    }

    function drawSummary() {
      const ready = items.filter(it => it.state === 'ready' || it.state === 'error');
      const assigned = ready.filter(it => it.studentId).length;
      const unassigned = ready.length - assigned;
      const done = items.filter(it => it.state === 'done').length;
      const skipped = items.filter(it => it.state === 'skip').length;
      uploadBtn.disabled = !assigned;
      uploadBtn.querySelector('.btn-label').textContent = assigned ? `העלאת ${assigned} מסמכים` : 'העלאה';
      fill(summary, items.length ? el('div', { class: 'stat-grid' },
        tile('שויכו אוטומטית', items.filter(it => it.auto).length, 'present'), tile('מוכנים להעלאה', assigned, 'approved'), tile('לא שויכו', unassigned, unassigned ? 'late' : 'none'),
        done ? tile('הועלו', done, 'present') : null, skipped ? tile('לא יועלו', skipped, 'none') : null) : null,
      done && unassigned ? el('div', { class: 'notice' }, icon('alert'), el('span', {}, `נותרו ${unassigned} מסמכים שלא הצלחנו לשייך. אפשר לבחור לכל אחד תלמיד ברשימה ולהעלות שוב.`)) : null);
    }

    function draw() {
      const order = it => (it.state === 'skip' ? 3 : !it.studentId ? 0 : it.state === 'done' ? 2 : 1);
      const sorted = [...items].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'he'));
      fill(host, items.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data docs-table' },
        el('thead', {}, el('tr', {}, ['קובץ', 'תלמיד', ''].map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, sorted.map(rowFor)))) : null);
      drawSummary();
    }

    const uploadBtn = button('העלאה', async () => {
      const queue = items.filter(it => (it.state === 'ready' || it.state === 'error') && it.studentId);
      if (!queue.length) return;
      progress.hidden = false;
      let n = 0, ok = 0;
      const bar = el('span', { style: { width: '0%' } });
      const label = el('strong', { class: 'num' }, `0/${queue.length}`);
      fill(progress, el('div', { class: 'progress-line' }, el('span', { class: 'att-bar progress-bar', role: 'progressbar', 'aria-label': 'התקדמות ההעלאה' }, bar), label));
      for (const it of queue) {
        it.state = 'uploading'; draw();
        try {
          const dataUrl = (await fileToDataUrl(it.file)).replace(/^data:[^;,]*/, `data:${mimeOf(it.file)}`);
          await api('POST', '/api/documents/upload', { studentId: it.studentId, dataUrl, title: titleOf(it.name), category: category.value, visibility: visibility.value });
          it.state = 'done'; ok++;
        } catch (err) { it.state = 'error'; it.error = err.message; }
        n++;
        bar.style.width = `${Math.round((n / queue.length) * 100)}%`;
        label.textContent = `${n}/${queue.length}`;
      }
      invalidateData();
      draw();
      setTimeout(drawSummary);          // אחרי שהכפתור חוזר למצב רגיל
      const left = items.filter(it => (it.state === 'ready' || it.state === 'error') && !it.studentId).length;
      toast(`הועלו ${ok} מסמכים${left ? ` · נותרו ${left} מסמכים שלא הצלחנו לשייך` : ''}`, { duration: 9000, kind: ok === queue.length ? 'ok' : 'error' });
    }, { variant: 'primary', iconName: 'upload', busyLabel: 'מעלה…' });
    uploadBtn.disabled = true;

    return el('div', { class: 'page' }, back,
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'העלאת מסמכים לפי מספר מזהה'),
        el('p', { class: 'muted', style: { margin: 0 } }, 'כל קובץ שבשם שלו מופיע מספר מזהה של תלמיד (למשל OY0123, oy-0123, scan_OY0123.pdf) נכנס למסמכים של אותו תלמיד.'))),
      el('section', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
        el('div', { class: 'form-grid' }, field('סיווג', visibility, { hint: 'אותו סיווג לכל הקבצים בהעלאה הזו' }), field('קטגוריה', category)),
        drop, el('div', { class: 'toolbar' }, button('בחירת תיקייה', () => folderInput.click(), { iconName: 'inbox' }), button('בחירת קבצים', () => filesInput.click(), { iconName: 'paperclip' })),
        folderInput, filesInput, list)),
      summary, progress, host,
      el('div', { class: 'form-actions sticky-actions' }, uploadBtn, el('span', { class: 'muted' }, 'שם המסמך יהיה שם הקובץ. אפשר לשנות אותו אחר כך בכרטיס התלמיד.')));
  });
}

const tile = (text, n, tone) => el('div', { class: `card stat-card tone-${tone}` }, el('div', { class: 'card-body stat' }, el('span', { class: 'stat-label' }, text), el('strong', { class: 'stat-value num' }, String(n ?? 0))));
