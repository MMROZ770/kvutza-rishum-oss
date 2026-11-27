// ייצוא טבלה: קובץ אקסל, PDF על הבלאנק של הישיבה (print.mjs), או גיליון Google בחשבון ההנהלה (עם אפשרויות שיתוף).
// כל כפתור ייצוא במערכת עובר דרך כאן, ולכן כל מה שאפשר להוריד כאקסל אפשר גם לפתוח כגיליון Google או להדפיס.
import { el, api, icon, button, field, input, select, toast, dialog, loadPref, savePref, STATUS } from './ui.mjs';
import { downloadXlsx } from './xlsx.mjs';
import { ctx } from './ctx.mjs';
import { printTable, measurer } from './print.mjs';
import { planPrint, longPeriod, statusParser } from './print-layout.mjs';

export { printTable };

let status = null;
async function sheetsStatus() {
  if (!status) { try { status = await api('GET', '/api/export/sheets/status'); } catch { status = { available: false }; } }
  return status;
}

/** טבלה בצורת שורות (שורת הכותרות ראשונה), כמו שהועברה פעם ל־CSV */
export const tableOfRows = (rows, sheetName = 'גיליון1') => ({ sheetName, columns: (rows[0] ?? []).map(header => ({ header: String(header ?? ''), width: 18 })), rows: rows.slice(1).map(r => r.map(v => (v == null ? '' : v))) });

/**
 * ייצוא: שואל לאן (אקסל, PDF או Google Sheets).
 * @param {string} filename
 * @param {{ sheetName?: string, columns: {header: string, type?: string, width?: number, date?: string, short?: string, keep?: boolean}[], rows: any[][], note?: string }} sheet
 *   date (YYYY-MM-DD) ו־short (שם הסדר): עמודה של סדר ביום מסוים. ב־PDF העמודות האלה מקובצות לפי יום ושבוע, ותקופה ארוכה מקבלת בחירה.
 *   keep: עמודה שחוזרת בכל דף כשהטבלה רחבה מדף (בלי סימון: שם ות"ז לפי הכותרת).
 * @param {{ print?: { subtitle?: string, mode?: string, keep?: number[] } }} [options]
 */
export async function exportTable(filename, sheet, options = {}) {
  // sheet.note (the calculation line of an attendance report): a line under the table in the Excel file, and at the bottom of every PDF page
  if (sheet.note && !options.print?.note) options = { ...options, print: { ...options.print, note: sheet.note } };
  const s = ctx.feature('sheets_export') ? await sheetsStatus() : { available: false };
  const last = loadPref('exportTarget', 'xlsx');
  const d = dialog({ title: 'ייצוא', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, `${sheet.rows.length.toLocaleString('he-IL')} שורות · ${sheet.columns.length} עמודות`),
    paperSwitch(),
    el('div', { class: 'export-choices' },
      el('button', { type: 'button', class: `export-choice${last === 'xlsx' ? ' preferred' : ''}`, onclick: () => { savePref('exportTarget', 'xlsx'); d.close(); downloadXlsx(filename, sheet); } },
        icon('download', { size: 26 }), el('strong', {}, 'קובץ אקסל'), el('span', { class: 'muted' }, 'יורד למחשב')),
      el('button', { type: 'button', class: `export-choice${last === 'pdf' ? ' preferred' : ''}`, onclick: () => { savePref('exportTarget', 'pdf'); const long = longPeriod(sheet); if (long) choosePdf(d, filename, sheet, long, options.print); else { d.close(); printTable(filename, sheet, options.print); } } },
        icon('file', { size: 26 }), el('strong', {}, 'PDF'), el('span', { class: 'muted' }, 'על הבלאנק של הישיבה, להדפסה או לשמירה')),
      s.available ? el('button', { type: 'button', class: `export-choice${last === 'sheets' ? ' preferred' : ''}`, onclick: () => { savePref('exportTarget', 'sheets'); d.close(); toSheets(filename, sheet, s); } },
        icon('table', { size: 26 }), el('strong', {}, 'Google Sheets'), el('span', { class: 'muted ltr', dir: 'ltr' }, s.account)) : null)),
    actions: [button('הגיליונות שלי', () => { d.close(); openSheetsList(); }, { variant: 'quiet', iconName: 'table' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

/** גודל הדף ל־PDF: Letter (ברירת המחדל בארצות הברית) או A4 (לדוחות שנשלחים להורים). נשמר לכל משתמש. */
function paperSwitch() {
  const cur = () => loadPref('printPaper', 'letter');
  const wrap = el('div', { class: 'inline-row paper-switch', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } });
  const draw = () => wrap.replaceChildren(el('span', { class: 'muted' }, 'גודל דף ל־PDF:'),
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'גודל דף' }, [['letter', 'Letter'], ['a4', 'A4']].map(([k, t]) =>
      el('button', { type: 'button', 'aria-pressed': String(cur() === k), onclick: () => { savePref('printPaper', k); draw(); } }, t))));
  draw();
  return wrap;
}

/**
 * PDF של טבלת סדרים לתקופה ארוכה (יותר מחודש): טבלה סדר־סדר לא נכנסת ברוחב של דף, ולכן בוחרים מה להדפיס,
 * עם הערכה של מספר העמודים בכל דרך.
 */
function choosePdf(d, filename, sheet, long, printOptions = {}) {
  const measure = measurer(document);
  const pages = mode => { try { return planPrint(sheet, { measure, parseStatus: statusParser(STATUS), mode, paper: loadPref('printPaper', 'letter'), note: printOptions?.note ?? '' }).estPages; } catch { return null; } };
  const last = loadPref('pdfLongMode', 'summary');
  const choice = (mode, iconName, title, text, n) => el('button', { type: 'button', class: `export-choice${last === mode ? ' preferred' : ''}`,
    onclick: () => { savePref('pdfLongMode', mode); d.close(); printTable(filename, sheet, { ...printOptions, mode }); } },
  icon(iconName, { size: 26 }), el('strong', {}, title), el('span', { class: 'muted' }, text), n ? el('span', { class: 'tag' }, `בערך ${n.toLocaleString('he-IL')} עמודים`) : null);
  d.body.replaceChildren(el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { style: { margin: 0 } }, `התקופה ארוכה (${long.days} ימים, ${long.slots.toLocaleString('he-IL')} סדרים), וטבלה סדר־סדר לא נכנסת ברוחב של דף. מה להדפיס?`),
    el('div', { class: 'export-choices' },
      choice('summary', 'list', 'סיכום', 'האחוזים של כל תלמיד, כללי ולפי סדר', pages('summary')),
      choice('weeks', 'calendar', 'סדר־סדר', 'כל שבוע בעמודים משלו', pages('weeks')))));
  d.body.querySelector('.export-choice.preferred, .export-choice')?.focus();
}

async function toSheets(filename, sheet, s) {
  const wait = dialog({ title: 'יוצר גיליון…', size: 'sm', body: el('p', { class: 'muted', style: { margin: 0 } }, 'הגיליון נוצר בחשבון Google של ההנהלה. זה לוקח כמה שניות.') });
  let made;
  try { made = await api('POST', '/api/export/sheets', { title: filename, sheetName: sheet.sheetName, columns: sheet.columns, rows: sheet.rows, ...(sheet.note ? { note: sheet.note } : {}) }); }
  catch (err) {
    wait.close();
    toast(err.message, { kind: 'error', duration: 14_000, action: { label: 'להוריד כאקסל', onClick: () => downloadXlsx(filename, sheet) } });
    return;
  }
  wait.close();
  shareDialog(made);
}

/** אחרי שהגיליון נוצר: ניהול השיתוף */
function shareDialog(made) { return manageSheet(made.id, { justMade: made }); }

const ROLE_LABEL = { reader: 'צפייה בלבד', commenter: 'צפייה והערות', writer: 'עריכה', owner: 'בעלים' };

/**
 * ניהול השיתוף של גיליון שהמערכת יצרה, במסך אחד: לכל אדם הרשאה משלו (צפייה / הערות / עריכה), הוספה מרשימת הצוות או כל כתובת,
 * הסרה, ו"כל מי שיש לו את הקישור" (הקישור מועתק אוטומטית). מי ששותף בעריכה יכול גם הוא לנהל את השיתוף מתוך המערכת.
 */
export async function manageSheet(id, { justMade = null, onChange = null } = {}) {
  let data, people = [];
  try { [data, people] = await Promise.all([api('GET', `/api/sheets/permissions?id=${encodeURIComponent(id)}`), sheetsStatus().then(s => s.people ?? []).catch(() => [])]); }
  catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); return; }
  const rows = new Map(data.people.filter(p => p.role !== 'owner').map(p => [p.email.toLowerCase(), { ...p, original: p.role }]));
  const removed = new Set();
  let link = data.link ?? 'off';
  const list = el('div', { class: 'share-list' });
  const owner = data.people.find(p => p.role === 'owner');
  const draw = () => {
    list.replaceChildren(...[
      owner ? el('div', { class: 'share-row' }, el('span', { class: 'share-who' }, el('strong', {}, owner.name ?? owner.email), el('span', { class: 'muted ltr', dir: 'ltr' }, owner.email)), el('span', { class: 'tag' }, ROLE_LABEL.owner)) : null,
      ...[...rows.values()].map(p => el('div', { class: 'share-row' },
        el('span', { class: 'share-who' }, el('strong', {}, p.name ?? people.find(x => x.email.toLowerCase() === p.email)?.name ?? p.email), el('span', { class: 'muted ltr', dir: 'ltr' }, p.email)),
        data.canManage ? select([['reader', ROLE_LABEL.reader], ['commenter', ROLE_LABEL.commenter], ['writer', ROLE_LABEL.writer]], { value: p.role, 'aria-label': `ההרשאה של ${p.email}`, onchange: e => { p.role = e.target.value; } }) : el('span', { class: 'tag' }, ROLE_LABEL[p.role] ?? p.role),
        data.canManage ? button('', () => { rows.delete(p.email); if (p.original) removed.add(p.email); draw(); }, { iconName: 'trash', variant: 'quiet', size: 'sm', ariaLabel: `הסרת ${p.email}` }) : null))].filter(Boolean));
    if (!rows.size && !owner) list.append(el('p', { class: 'muted', style: { margin: 0 } }, 'הגיליון לא שותף עם אף אחד.'));
  };
  const addEmail = input({ type: 'text', dir: 'ltr', placeholder: 'name@example.com', autocomplete: 'off', 'aria-label': 'כתובת מייל להוספה' });
  const addRole = select([['reader', ROLE_LABEL.reader], ['commenter', ROLE_LABEL.commenter], ['writer', ROLE_LABEL.writer]], { value: 'reader', 'aria-label': 'הרשאה לכתובת החדשה' });
  const add = email => {
    for (const e of String(email).split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean)) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) { toast(`כתובת לא תקינה: ${e}`, { kind: 'error' }); continue; }
      rows.set(e, { email: e, role: addRole.value, original: rows.get(e)?.original ?? null }); removed.delete(e);
    }
    addEmail.value = ''; draw();
  };
  addEmail.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(addEmail.value); } });
  const pick = select([['', 'הוספה מרשימת הצוות…'], ...people.map(p => [p.email, `${p.name} · ${p.email}`])], { 'aria-label': 'הוספה מרשימת הצוות', onchange: e => { if (e.target.value) add(e.target.value); e.target.value = ''; } });
  const linkSel = select([['off', 'כבוי: רק מי שברשימה'], ['reader', 'כל מי שיש לו את הקישור: צפייה'], ['commenter', 'כל מי שיש לו את הקישור: הערות'], ['writer', 'כל מי שיש לו את הקישור: עריכה']], { value: link, 'aria-label': 'שיתוף בקישור', disabled: !data.canManage, onchange: e => { link = e.target.value; warn.hidden = link === 'off'; } });
  const warn = el('p', { class: 'notice notice-warn', style: { margin: 0 }, hidden: link === 'off' }, icon('alert'), 'כל מי שיקבל את הקישור יוכל לפתוח את הגיליון, גם בלי חשבון. מתאים רק לנתונים שמותר להעביר הלאה.');
  const copy = async () => { try { await navigator.clipboard.writeText(data.url); toast('הקישור הועתק'); } catch { toast('לא הצלחנו להעתיק את הקישור', { kind: 'error' }); } };
  draw();
  const d = dialog({ title: justMade ? 'הגיליון נוצר' : data.title, size: 'md', body: el('div', { style: { display: 'grid', gap: '14px' } },
    justMade ? el('p', { style: { margin: 0 } }, `${justMade.rows.toLocaleString('he-IL')} שורות נשמרו בגיליון חדש.`, justMade.demo ? ' (הדגמה: לא נוצר גיליון אמיתי)' : '') : null,
    el('div', { class: 'toolbar' }, el('a', { class: 'btn btn-primary', href: data.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'פתיחת הגיליון'), button('העתקת הקישור', copy, { iconName: 'copy' })),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מי יכול לפתוח'), list,
      data.canManage ? el('div', { class: 'toolbar' }, addEmail, addRole, button('הוספה', () => add(addEmail.value), { size: 'sm', iconName: 'plus' })) : null,
      data.canManage ? pick : el('p', { class: 'muted', style: { margin: 0 } }, 'רק מי שיצר את הגיליון או מי ששותף בעריכה יכולים לשנות את השיתוף.')),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'קישור'), linkSel, warn)),
    actions: [data.canManage ? button('שמירה', async () => {
      if (addEmail.value.trim()) add(addEmail.value);
      try {
        const res = await api('POST', '/api/sheets/permissions', { id, people: [...rows.values()].map(p => ({ email: p.email, role: p.role })), remove: [...removed], link, confirmLink: link !== 'off' });
        if (link !== 'off') await copy();
        toast(link !== 'off' ? 'השיתוף נשמר, והקישור הועתק' : 'השיתוף נשמר'); d.close(); onChange?.(res);
      } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
    }, { variant: 'primary' }) : null, button('סגירה', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
  return d;
}

/** הגיליונות שהמערכת יצרה ושותפו איתי (או שיצרתי), עם פתיחה וניהול שיתוף */
export async function openSheetsList() {
  let data;
  try { data = await api('GET', '/api/sheets'); } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const body = data.sheets.length ? el('ul', { class: 'plain-list sheets-list' }, data.sheets.map(sh => el('li', { class: 'share-row' },
    el('span', { class: 'share-who' }, el('strong', {}, sh.title), el('span', { class: 'muted' }, [sh.kind === 'live' ? 'הגיליון החי' : 'ייצוא', sh.by, sh.linkRole ? 'פתוח בקישור' : `${sh.shares.length} שותפים`].filter(Boolean).join(' · '))),
    el('a', { class: 'btn btn-quiet btn-sm', href: sh.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external', { size: 16 }), 'פתיחה'),
    button(sh.canManage ? 'שיתוף' : 'מי שותף', () => { d.close(); manageSheet(sh.id, { onChange: () => openSheetsList() }); }, { size: 'sm', variant: 'quiet', iconName: 'users' }))))
    : el('p', { class: 'muted', style: { margin: 0 } }, 'עדיין אין גיליונות Google שנוצרו מהמערכת או ששותפו איתך.');
  const d = dialog({ title: 'גיליונות Google', size: 'md', body, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
}
ctx.openSheets = openSheetsList;

/** rows with the header row first (what used to be downloaded as CSV) */
export const exportRows = (filename, rows) => exportTable(String(filename).replace(/\.csv$/i, ''), tableOfRows(rows));
