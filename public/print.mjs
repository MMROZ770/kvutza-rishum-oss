// PDF: בונה את דפי ה־A4 של טבלה בתוך מסמך נפרד (מסגרת נסתרת) ופותח את חלון ההדפסה של הדפדפן, שבו בוחרים "שמירה כ־PDF".
// הפריסה מחושבת מראש (print-layout.mjs), וכל דף הוא קופסה בגודל A4 בדיוק: הבלאנק, כותרת, חלק מהטבלה ומספר עמוד.
// כך הדפדפן לא מקטין את הדף, לא חותך שורות ולא מוסיף דפים משלו, והתוצאה זהה בכל מחשב.
//
// למה חלון ההדפסה ולא ספריית PDF: ספריות ה־PDF שרצות בדפדפן בלי שלב בנייה (jsPDF, pdfmake, pdf-lib) לא מסדרות טקסט מימין לשמאל:
// עברית מעורבת במספרים ובאנגלית יוצאת הפוכה, וצריך לצרף להן גופן שלם. מנוע הטקסט של הדפדפן עושה את זה נכון, ולכן הוא מצייר את הדפים.
import { STATUS, toast, loadPref } from './ui.mjs';
import { planPrint, paginate, statusParser, GEOM, LEGEND, dayLabel, subLabel, vpad } from './print-layout.mjs';
import { hebrewDate, todayIso } from './hebrew.mjs';

const PX_MM = 25.4 / 96;
const sum = a => a.reduce((n, x) => n + x, 0);

/** יוצר אלמנטים במסמך של ההדפסה. עיצוב רק דרך CSSOM (style.setProperty), שמותר במדיניות האבטחה. */
function maker(doc) {
  return (tag, attrs = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') for (const [p, val] of Object.entries(v)) n.style.setProperty(p, val);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
}

/** רוחב טקסט במ"מ בגופן של 10pt, לפי הגופן של ההדפסה (Heebo) */
export function measurer(doc) {
  const ctx = doc.createElement('canvas').getContext('2d');
  const cache = new Map();
  let weight = null;
  return (text, bold = false) => {
    const key = (bold ? '1' : '0') + text;
    let w = cache.get(key);
    if (w === undefined) {
      if (weight !== bold) { ctx.font = `${bold ? 700 : 400} 100px Heebo, Arial, sans-serif`; weight = bold; }
      w = ctx.measureText(text).width * 10 * 25.4 / 7200;   // 100px -> 10pt -> מ"מ
      cache.set(key, w);
    }
    return w;
  };
}

/**
 * הבלאנק לרוחב: הכיתוב בשני הצדדים בגודלו, הפסים והכתובת שביניהם נמתחים לרוחב החדש.
 * במקור (1700x350): הכיתוב עד שורה 240, ומתחתיו שני פסים כפולים עם הכתובת באמצע (בערך 530 עד 1185).
 * מחזיר data URL, או את הקובץ המקורי אם משהו לא עבד.
 */
function wideLetterhead(doc, img, aspect) {
  try {
    const W0 = img.naturalWidth, H0 = img.naturalHeight;
    if (!W0 || !H0) return '/letterhead.jpg';
    const W = Math.max(W0, Math.round(H0 * aspect));
    const c = doc.createElement('canvas'); c.width = W; c.height = H0;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H0);
    const k = W0 / 1700;                                   // הקואורדינטות נמדדו על תמונה ברוחב 1700
    const split = Math.round(240 * k), half = Math.round(W0 / 2);
    // החלק העליון: הכיתוב באנגלית בצד שמאל, בעברית בצד ימין, ורווח לבן ביניהם
    g.drawImage(img, 0, 0, half, split, 0, 0, half, split);
    g.drawImage(img, half, 0, W0 - half, split, W - (W0 - half), 0, W0 - half, split);
    // החלק התחתון: הכתובת באמצע בגודלה, והפסים משני צדיה נמתחים עד הקצוות
    const a0 = Math.round(530 * k), a1 = Math.round(1185 * k), e0 = Math.round(100 * k), e1 = Math.round(1600 * k);
    const hB = H0 - split, mid = Math.round(W / 2), aw = a1 - a0;
    const left = mid - Math.round(aw / 2), right = left + aw;
    const rightEdge = W - (W0 - e1);
    g.drawImage(img, 0, split, e0, hB, 0, split, e0, hB);                              // שוליים שמאליים
    g.drawImage(img, e0, split, a0 - e0, hB, e0, split, left - e0, hB);                 // פסים משמאל (נמתחים)
    g.drawImage(img, a0, split, aw, hB, left, split, aw, hB);                           // הכתובת
    g.drawImage(img, a1, split, e1 - a1, hB, right, split, rightEdge - right, hB);       // פסים מימין (נמתחים)
    g.drawImage(img, e1, split, W0 - e1, hB, rightEdge, split, W0 - e1, hB);            // שוליים ימניים
    return c.toDataURL('image/png');
  } catch { return '/letterhead.jpg'; }
}

/**
 * בונה את דפי ההדפסה בתוך doc (מסמך ריק). מחזיר את מספר הדפים והפריסה.
 * @param {Document} doc
 * @param {string} title
 * @param {{ columns: object[], rows: any[][] }} sheet
 * @param {{ subtitle?: string, mode?: 'auto'|'full'|'weeks'|'summary', keep?: number[], note?: string }} options
 *   note: שורה בתחתית כל דף, מעל שורת העמוד (בדוח נוכחות: שורת החישוב)
 */
export async function renderPrint(doc, title, sheet, { subtitle = '', mode = 'auto', keep, paper = loadPref('printPaper', 'letter'), note = '' } = {}) {
  const h = maker(doc);
  const root = doc.documentElement;
  root.lang = 'he'; root.dir = 'rtl';
  doc.title = title;
  const css = h('link', { rel: 'stylesheet', href: '/print.css' });
  const cssReady = new Promise(res => { css.addEventListener('load', res, { once: true }); css.addEventListener('error', res, { once: true }); });
  doc.head.append(css);
  const lh = h('img', { src: '/letterhead.jpg', alt: '' });
  const lhReady = lh.decode().catch(() => {});
  await cssReady;
  // הגופן חייב להיות טעון לפני המדידה, אחרת הרוחבים מחושבים לפי גופן אחר
  const probe = h('div', { class: 'probe' }, 'אבג abc 123 ✓✗', h('b', {}, 'אבג abc 123'));
  doc.body.append(probe);
  try { await Promise.all([doc.fonts.load('400 10px Heebo', 'אבג abc'), doc.fonts.load('700 10px Heebo', 'אבג abc')]); await doc.fonts.ready; } catch { /* גופן חלופי */ }
  await lhReady;
  const ratio = lh.naturalWidth > 0 ? lh.naturalHeight / lh.naturalWidth : GEOM.lhRatio;

  const plan = planPrint(sheet, { measure: measurer(doc), parseStatus: statusParser(STATUS), mode, keep, ratio, paper, note });
  const { box, fontPt } = plan;
  const vars = { '--m-top': GEOM.margin.top, '--m-side': GEOM.margin.side, '--m-bottom': GEOM.margin.bottom, '--lh-w': box.lhW, '--lh-h': box.lhH,
    '--lh-gap': GEOM.lhGap, '--title-h': GEOM.title, '--foot-h': box.foot, '--body-h': box.body, '--vpad': vpad(fontPt), '--pw': box.page.w, '--ph': box.page.h,
    '--note-h': box.noteH, '--note-line': GEOM.note };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, `${v.toFixed(3)}mm`);
  // דפים לרוחב: גם כלל כללי לכל המסמך, לדפדפנים שלא מכירים דפים בשם (page: land)
  // גודל הדף (Letter או A4, לאורך או לרוחב): כלל כללי לכל המסמך, כולל דפדפנים שלא מכירים דפים בשם (page: land)
  try {
    css.sheet.insertRule(`@page { size: ${box.page.w}mm ${box.page.h}mm; margin: 0; }`, css.sheet.cssRules.length);
    css.sheet.insertRule(`@page land { size: ${box.page.w}mm ${box.page.h}mm; margin: 0; }`, css.sheet.cssRules.length);
  } catch { /* ה־CSS לא נטען */ }
  // לרוחב: הבלאנק נבנה מחדש ברוחב הדף. הכיתוב בעברית ובאנגלית נשאר בגודלו בשני הצדדים, ורק הפסים והרווח ביניהם נמתחים.
  const lhSrc = box.orientation === 'landscape' ? wideLetterhead(doc, lh, box.lhW / box.lhH) : '/letterhead.jpg';

  const cols = sheet.columns;
  const keepSet = new Set(plan.keep);
  const kindCls = i => `k-${plan.kinds[i]}${keepSet.has(i) ? ' keep' : ''}`;
  const sameDay = (a, b) => a != null && b != null && plan.dated[a] && plan.dated[b] && cols[a].date === cols[b].date;
  const dayStarts = g => g.cols.map((i, j) => plan.dated[i] && !sameDay(g.cols[j - 1], i));
  const shell = g => {
    const starts = dayStarts(g);
    const t = h('table', { class: 'pt', style: { width: `${sum(g.widths).toFixed(2)}mm`, 'font-size': `${fontPt}pt` } },
      h('colgroup', {}, g.widths.map(w => h('col', { style: { width: `${w.toFixed(2)}mm` } }))));
    if (!g.dated) {
      t.append(h('thead', {}, h('tr', {}, g.cols.map(i => h('th', { class: kindCls(i), scope: 'col' }, String(cols[i].header ?? ''))))));
      return t;
    }
    // טבלת סדרים: שורה עליונה עם היום (על כל הסדרים שלו), ומתחתיה שם הסדר
    const top = h('tr'), bottom = h('tr');
    g.cols.forEach((i, j) => {
      if (!plan.dated[i]) { top.append(h('th', { class: kindCls(i), rowspan: 2, scope: 'col' }, String(cols[i].header ?? ''))); return; }
      if (starts[j]) {
        let n = 1;
        while (sameDay(g.cols[j + n], i)) n++;
        const d = dayLabel(cols[i].date);
        top.append(h('th', { class: 'day day-start', colspan: n, scope: 'colgroup' }, d.date, h('small', {}, d.weekday)));
      }
      bottom.append(h('th', { class: `sub ${kindCls(i)}${starts[j] ? ' day-start' : ''}`, scope: 'col' }, subLabel(cols[i])));
    });
    t.append(h('thead', {}, top, bottom));
    return t;
  };

  // כל קבוצת עמודות: מודדים את הגובה של כל שורה ברוחב הסופי, ומחלקים לדפים בלי לחתוך שורה
  const host = h('div', { class: 'measure', style: { width: `${box.w}mm` } });
  doc.body.append(host);
  const pages = [];
  for (const g of plan.groups) {
    const starts = dayStarts(g);
    const trs = sheet.rows.map(r => h('tr', {}, g.cols.map((i, j) => {
      const v = plan.view(r[i], i);
      return h('td', { class: `${kindCls(i)}${v.cls ? ` ${v.cls}` : ''}${starts[j] ? ' day-start' : ''}`, dir: v.ltr ? 'ltr' : null }, v.text);
    })));
    const t = shell(g);
    t.append(h('tbody', {}, trs));
    host.replaceChildren(t);
    const headH = t.tHead.getBoundingClientRect().height * PX_MM;
    const heights = trs.map(tr => tr.getBoundingClientRect().height * PX_MM);
    const chunks = paginate(heights, box.body - headH - GEOM.safety);
    chunks.forEach(([a, b], k) => { const pt = shell(g); pt.append(h('tbody', {}, trs.slice(a, b))); pages.push({ g, table: pt, cont: k > 0 }); });
  }
  host.remove(); probe.remove();

  const today = hebrewDate(todayIso());
  const sub = subtitle || `${today} · ${sheet.rows.length.toLocaleString('he-IL')} שורות`;
  const legend = plan.legend ? h('div', { class: 'pf-legend' }, LEGEND.map(([mark, label, cls]) => h('span', {}, h('b', { class: `mark ${cls}` }, mark), label))) : null;
  doc.body.append(...pages.map((p, n) => h('section', { class: `page paper-${box.paper}${box.orientation === 'landscape' ? ' land' : ''}` },
    h('img', { class: 'lh', src: lhSrc, alt: '' }),
    h('div', { class: 'ph-title' }, h('h1', {}, title),
      h('p', { class: 'ph-sub' }, sub, p.g.label ? [' · ', h('b', {}, p.g.label)] : null, p.cont ? ' (המשך)' : null)),
    h('div', { class: 'pbody' }, p.table),
    h('footer', { class: 'pf' }, note ? h('div', { class: 'pf-note' }, note) : null, legend?.cloneNode(true),
      h('div', { class: 'pf-row' }, h('span', {}, `הופק ממערכת הרישום · ${today}`), h('span', { class: 'pn' }, `עמוד ${n + 1} מתוך ${pages.length}`), h('span', {}, p.g.label || title))))));
  // הבלאנק בכל דף מוכן לפני שנפתח חלון ההדפסה (אחרת דף יכול לצאת בלי הכותרת)
  await Promise.all([...doc.querySelectorAll('img.lh')].map(img => img.decode().catch(() => {})));
  return { pages: pages.length, plan };
}

/**
 * PDF: עמוד מעוצב על הבלאנק של הישיבה, עם הטבלה בצבעים ובסימנים של המערכת. נפתח בחלון ההדפסה של הדפדפן,
 * ושם בוחרים "שמירה כ־PDF". הכיוון (לאורך / לרוחב), גודל הגופן והחלוקה לדפים נקבעים לבד.
 * @param {string} title @param {{ columns: object[], rows: any[][] }} sheet
 * @param {{ subtitle?: string, mode?: 'auto'|'full'|'weeks'|'summary', keep?: number[] }} [options]
 */
export async function printTable(title, sheet, options = {}) {
  title = String(title ?? '').replace(/\.(xlsx|csv|pdf)$/i, '');
  const busy = toast('מכין את ה־PDF…', { duration: 20_000 });
  const frame = document.createElement('iframe');
  frame.title = 'הדפסה';
  Object.assign(frame.style, { position: 'fixed', inset: '0', width: '0', height: '0', border: '0', visibility: 'hidden' });
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.open(); doc.write('<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
    await renderPrint(doc, title, sheet, options);
  } catch (err) {
    busy(); frame.remove();
    toast(`לא הצלחנו להכין את ה־PDF: ${err.message}`, { kind: 'error', duration: 10_000 });
    return;
  }
  busy();
  setTimeout(() => frame.remove(), 60_000);
  // שם הקובץ שהדפדפן מציע ב"שמירה כ־PDF" נלקח מכותרת הדף
  const appTitle = document.title;
  const restore = () => { if (document.title === title) document.title = appTitle; };
  document.title = title;
  frame.contentWindow.addEventListener('afterprint', restore, { once: true });
  setTimeout(restore, 60_000);
  try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch { restore(); toast('חלון ההדפסה לא נפתח', { kind: 'error' }); return; }
  toast('בחלון ההדפסה בוחרים "שמירה כ־PDF" כדי לשמור קובץ.', { duration: 7000 });
}
