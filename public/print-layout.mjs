// הדפסת טבלה ל־PDF: חישוב הפריסה על דפי A4, בלי DOM (ולכן נבדק גם ב־Node). הדפים עצמם נבנים ב־print.mjs.
// כל המידות במילימטרים, וגודל הגופן בנקודות (pt). המידות של הטקסט מגיעות מפונקציית measure: רוחב הטקסט במ"מ בגופן של 10pt.
//
// הסדר: קודם מנסים טבלה אחת ברוחב הדף (לאורך, ואם צריך לרוחב, ואז גופן קטן יותר עד המינימום הקריא).
// אם גם כך היא לא נכנסת, העמודות מתחלקות לקבוצות ברוחב דף, ועמודות הזיהוי (שם, ות"ז כשיש) חוזרות בכל קבוצה.
// עמודות של סדרים (עם date) נשארות יחד לפי שבוע, ואם שבוע לא נכנס, לפי יום.
import { hebrewParts, weekdayIndex, weekdayLetter, addDays } from './hebrew.mjs';

export const A4 = { w: 210, h: 297 };
/** גדלי דף: Letter (ברירת המחדל בארצות הברית) ו־A4 (לדוחות שנשלחים להורים בארץ) */
export const PAPER = { letter: { w: 215.9, h: 279.4, label: 'Letter' }, a4: { ...A4, label: 'A4' } };
/**
 * מידות קבועות של הדף (מ"מ): שוליים, הבלאנק (ביחס הגובה/רוחב שלו), שורת הכותרת, שורת העמוד, שורת המקרא,
 * ושורת ההערה (שורת החישוב): note = גובה שורה אחת שלה, notePt = גודל הגופן שלה (print.css, .pf-note)
 */
export const GEOM = { margin: { top: 8, bottom: 7, side: 9 }, lhMaxW: 186, lhRatio: 350 / 1700, lhGap: 1.5, title: 11.5, footer: 5, legend: 4, note: 3.1, notePt: 6.5, safety: 1.2 };
export const FONT = { max: 10, min: 6.5 };
const PT = 25.4 / 72;
const BORDER = 0.3;                               // קו בין עמודות + מרווח קטן נגד שבירת שורה בגלל עיגול
const PAD = { text: 1.1, number: 0.8, percent: 0.8, status: 0.45 };
const TEXT_CAP = 52, KEEP_CAP = 48, WORD_CAP = 44, HEAD_LINE = 26;   // מ"מ בגופן 10pt
export const SUB_SCALE = 0.85;                    // כותרות היום והסדר בטבלת נוכחות קטנות מעט
const isIso = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const sum = a => a.reduce((n, x) => n + x, 0);

/** גובה שורה אחת (מ"מ) והריפוד האנכי של תא, לפי גודל הגופן */
export const vpad = f => (f >= 8.5 ? 0.8 : 0.45);
export const rowHeight = f => f * PT * 1.25 + 2 * vpad(f) + 0.27;

/**
 * גודל הדף והשטח שנשאר לטבלה, לאורך או לרוחב.
 * note: רוחב שורת ההערה במ"מ (בגופן שלה; true = שורה אחת). שורה ארוכה מרוחב הדף נשברת, וכל שורה נוספת תופסת מקום מהטבלה.
 */
export function pageBox(orientation, { legend = false, ratio = GEOM.lhRatio, paper = 'a4', note = false } = {}) {
  const size = PAPER[paper] ?? PAPER.a4;
  const page = orientation === 'landscape' ? { w: size.h, h: size.w } : { w: size.w, h: size.h };
  const w = page.w - 2 * GEOM.margin.side;
  // לרוחב: הבלאנק נמתח לכל רוחב הדף (רק הפסים נמתחים; הכיתוב נשאר בגודלו), ולכן הגובה שלו כמו בדף לאורך
  const lhW = orientation === 'landscape' ? w : Math.min(w, GEOM.lhMaxW);
  const lhH = Math.min(w, GEOM.lhMaxW) * ratio;
  const noteH = note ? GEOM.note * Math.max(1, Math.ceil(Number(note) / w)) + 0.4 : 0;
  const foot = GEOM.footer + (legend ? GEOM.legend : 0) + noteH;
  const body = page.h - GEOM.margin.top - GEOM.margin.bottom - lhH - GEOM.lhGap - GEOM.title - foot;
  return { orientation, paper: PAPER[paper] ? paper : 'a4', page, w, tw: w - 0.5, lhW, lhH, noteH, foot, body };
}

// ===== סימני נוכחות =====
/** הסימן בהדפסה (כמו בטבלה שבמסך) ומחלקת הצבע לכל מצב */
export const STATUS_MARK = { present: ['✓', 'g'], late: ['◷', 'a'], absent: ['✗', 'r'], approved: ['א', 'b'], none: ['—', 'n'], suspended: ['⏸', 'n'],
  uncounted: ['✓', 'u'], 'uncounted-late': ['◷', 'u'], 'suspended-marked': ['✓', 'u'] };
const BY_SYMBOL = { '✓': 'present', '✗': 'absent', 'א': 'approved', '—': 'none', '⏸': 'suspended', '◷': 'late' };
export const LEGEND = [['✓', 'נוכח', 'g'], ['12׳', 'איחור (דקות)', 'a'], ['א 12׳', 'איחור באישור', 'a'], ['✗', 'חסר', 'r'], ['א', 'באישור', 'b'], ['—', 'לא התקיים רישום', 'n'], ['⏸', 'מושהה', 'n']];

/**
 * מזהה ערך של משבצת נוכחות לפי התוויות של המערכת (STATUS מ־ui.mjs: "נוכח", "איחור 12", "חסר"...), או לפי הסימן עצמו.
 * @returns {(v: any) => ({ key: string, minutes: number|null } | null)}
 */
export function statusParser(STATUS = {}) {
  const byLabel = new Map(Object.entries(STATUS).filter(([k]) => STATUS_MARK[k]).map(([k, s]) => [s.label, k]));
  return v => {
    // round 22: "איחור 44 · באישור" (a late seder with an approval) prints as "א 44׳"
    const raw = String(v ?? '').trim();
    const approved = / · באישור$/.test(raw);
    const t = approved ? raw.replace(/ · באישור$/, '') : raw;
    if (!t) return null;
    const m = /^(.*?)(?:\s+(\d{1,3}))?$/.exec(t);
    const key = byLabel.get(t) ?? byLabel.get(m[1]) ?? BY_SYMBOL[t] ?? (/^\d{1,3}[׳']$/.test(t) ? 'late' : null);
    if (!key) return null;
    const minutes = key === 'late' || key === 'uncounted-late' ? (m[2] ? Number(m[2]) : /^\d/.test(t) ? parseInt(t, 10) : null) : null;
    return { key, minutes, approved: approved && key === 'late' };
  };
}

/** סוג כל עמודה: percent / number / status (כל הערכים הם מצבי נוכחות) / text */
export function columnKinds(columns, rows, parseStatus = () => null) {
  return columns.map((c, i) => {
    if (c.type === 'percent') return 'percent';
    if (c.type === 'number') return 'number';
    let any = false;
    for (const r of rows) {
      const v = r[i];
      if (v == null || v === '') continue;
      if (!parseStatus(v)) return 'text';
      any = true;
    }
    return any || isIso(c.date) ? 'status' : 'text';
  });
}

/** מה מודפס בתא ובאיזה צבע */
export function cellView(v, kind, parseStatus = () => null) {
  if (v == null || v === '') return { text: '', cls: '' };
  if (kind === 'percent') {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && String(v).trim() !== '' ? { text: `${Math.round(n * 100)}%`, cls: `num ${n > 0.7 ? 'g' : n > 0.4 ? 'y' : 'r'}` } : { text: String(v), cls: 'num' };
  }
  if (kind === 'number') return { text: String(v), cls: 'num' };
  if (kind === 'status') {
    const s = parseStatus(v);
    if (s) { const [symbol, cls] = STATUS_MARK[s.key]; return { text: `${s.approved ? 'א ' : ''}${s.minutes != null ? `${s.minutes}׳` : symbol}`, cls: `mark ${cls}` }; }
  }
  const t = String(v);
  // טלפון, מייל וכל טקסט בלי אותיות עבריות: משמאל לימין (אחרת "+1-718..." מוצג עם הפלוס בסוף)
  const ltr = !/[\u0590-\u05FF]/.test(t) && /[A-Za-z@+]/.test(t);
  return { text: t, cls: /^[\d.,:/%+-]+$/.test(t) && t.length <= 12 ? 'num' : '', ltr };
}

// ===== עמודות הזיהוי =====
const NAME_RE = /^(שם|שם מלא|שם התלמיד|תלמיד|שם משפחה|שם פרטי|רושם)$/;
const ID_RE = /^(ת[.״"׳']?ז\.?|תעודת זהות|מס(פר|׳|')? ?זהות|מזהה|ID)$/i;
/** עמודות שחוזרות בכל קבוצת עמודות: מה שסומן keep, ואחרת שם ות"ז לפי הכותרת, ואם אין, העמודה הראשונה */
export function detectKeep(columns) {
  const marked = columns.map((c, i) => (c.keep ? i : -1)).filter(i => i >= 0);
  if (marked.length) return marked;
  const found = columns.map((c, i) => (c.keep !== false && !isIso(c.date) && (NAME_RE.test(String(c.header ?? '').trim()) || ID_RE.test(String(c.header ?? '').trim())) ? i : -1)).filter(i => i >= 0).slice(0, 3);
  return found.length ? found : columns.length ? [0] : [];
}

// ===== תאריכים =====
const weekOf = iso => addDays(iso, -weekdayIndex(iso));
/** "ה׳–י״א כסלו", או "כ״ה מרחשון – ב׳ כסלו" כשהטווח עובר חודש */
export function rangeLabel(a, b) {
  const pa = hebrewParts(a), pb = hebrewParts(b);
  if (a === b) return `${pa.dayText} ${pa.month}`;
  return pa.month === pb.month ? `${pa.dayText}–${pb.dayText} ${pb.month}` : `${pa.dayText} ${pa.month} – ${pb.dayText} ${pb.month}`;
}
export const dayLabel = iso => { const p = hebrewParts(iso); return { date: `${p.dayText} ${p.month}`, weekday: `יום ${weekdayLetter(iso)}` }; };
/** שם הסדר בכותרת: short, ואחרת הכותרת בלי התאריך שבתחילתה */
export function subLabel(c) {
  if (c.short) return String(c.short);
  const h = String(c.header ?? '');
  if (!isIso(c.date)) return h;
  const d = dayLabel(c.date).date;
  return h.startsWith(d + ' ') ? h.slice(d.length + 1) : h;
}

// ===== מידות העמודות =====
function columnMetrics(columns, rows, kinds, view, keepSet, measure) {
  const perDay = new Map();
  columns.forEach(c => { if (isIso(c.date)) perDay.set(c.date, (perDay.get(c.date) ?? 0) + 1); });
  return columns.map((c, i) => {
    const kind = kinds[i];
    const bold = keepSet.has(i) || kind === 'percent' || kind === 'status';   // שמות, אחוזים וסימנים מודגשים בהדפסה
    const seen = new Set();
    let full = 0, word = 0;
    for (const r of rows) {
      const t = view(r[i], i).text;
      if (!t || seen.has(t)) continue;
      seen.add(t);
      const w = measure(t, bold);
      if (w > full) full = w;
      if (kind === 'text' && !bold && w > word) for (const p of t.split(/\s+/)) word = Math.max(word, measure(p, false));
    }
    const dated = isIso(c.date);
    const head = dated ? subLabel(c) : String(c.header ?? '');
    const scale = dated ? SUB_SCALE : 1;
    const hFull = measure(head, true) * scale;
    const hWord = Math.max(0, ...head.split(/\s+/).map(p => measure(p, true) * scale));
    const nowrap = kind !== 'text' || bold;
    const cap = keepSet.has(i) ? KEEP_CAP : TEXT_CAP;
    let min = Math.max(nowrap ? Math.min(full, cap) : Math.min(word, WORD_CAP), hWord);
    // יום עם סדר אחד (יום שישי): שם החודש בכותרת היום צריך להיכנס ברוחב של עמודה אחת
    if (dated && perDay.get(c.date) === 1) { const d = dayLabel(c.date); min = Math.max(min, ...[...d.date.split(' '), ...d.weekday.split(' ')].map(p => measure(p, true) * SUB_SCALE * 1.08)); }
    const max = Math.max(min, Math.min(full, cap), Math.min(hFull, HEAD_LINE));
    return { min, max, pad: 2 * (PAD[kind] ?? PAD.text) + BORDER, grow: kind === 'text' && !keepSet.has(i) ? 2.5 : 1.6 };
  });
}
const minW = (m, f) => m.min * f / 10 + m.pad;
const maxW = (m, f) => m.max * f / 10 + m.pad;
/** רוחב נוח לחלוקה לקבוצות: מספרים, סימנים ושמות בלי שבירה; טקסט ארוך באמצע הדרך */
const prefW = (m, f) => (m.grow > 2 && m.max > 30 ? (minW(m, f) + maxW(m, f)) / 2 : maxW(m, f));

/**
 * רוחב לכל עמודה (מ"מ) כך שהטבלה נכנסת ב־W. בלי wrap: רק אם הכל נכנס בשורה אחת. רוחב שנשאר מתחלק בין העמודות (טקסט עד פי 2.5, השאר עד פי 1.6).
 * @returns {number[] | null}
 */
export function fitWidths(metrics, cols, f, W, wrap = true) {
  const mn = cols.map(i => minW(metrics[i], f)), mx = cols.map(i => maxW(metrics[i], f));
  const sMin = sum(mn), sMax = sum(mx);
  if (sMax <= W) {
    const w = mx.slice();
    let extra = W - sMax;
    const cap = cols.map((i, j) => mx[j] * (metrics[i].grow ?? 2.5));
    for (let round = 0; round < 6 && extra > 0.05; round++) {
      const open = w.map((x, j) => x < cap[j] - 1e-6);
      const base = sum(w.filter((_, j) => open[j]));
      if (!base) break;
      let used = 0;
      for (let j = 0; j < w.length; j++) if (open[j]) { const nx = Math.min(cap[j], w[j] + extra * w[j] / base); used += nx - w[j]; w[j] = nx; }
      extra -= used;
    }
    return w;
  }
  if (!wrap || sMin > W) return null;
  // צריך לשבור שורות: קודם עמודות קצרות מקבלות את כל הרוחב שלהן (תאריך, "חדר 134"), והטקסט הארוך נשבר
  const w = mn.slice();
  let budget = W - sMin;
  const order = w.map((_, j) => j).sort((a, b) => (mx[a] - mn[a]) - (mx[b] - mn[b]));
  let k = 0;
  for (; k < order.length; k++) {
    const j = order[k], need = mx[j] - mn[j];
    if (need > budget) break;
    w[j] = mx[j]; budget -= need;
  }
  const rest = order.slice(k), needs = sum(rest.map(j => mx[j] - mn[j]));
  for (const j of rest) w[j] += needs > 0 ? budget * (mx[j] - mn[j]) / needs : 0;
  return w;
}

/** חלוקה מאוזנת של יחידות (לפי הסדר) לכמה שפחות קבוצות, שכל אחת עד C, ובערך באותו רוחב */
export function balancedPartition(widths, C) {
  const pack = cap => {
    const groups = [];
    let cur = [], used = 0;
    widths.forEach((w, i) => {
      if (cur.length && used + w > cap) { groups.push(cur); cur = []; used = 0; }
      cur.push(i); used += w;
    });
    if (cur.length) groups.push(cur);
    return groups;
  };
  if (!widths.length) return [];
  if (Math.max(...widths) > C) return null;
  const n = pack(C).length;
  let lo = Math.max(Math.max(...widths), sum(widths) / n), hi = C;
  for (let k = 0; k < 24 && hi - lo > 0.05; k++) { const mid = (lo + hi) / 2; if (pack(mid).length <= n) hi = mid; else lo = mid; }
  return pack(hi);
}

/** חלוקת השורות לדפים לפי הגובה של כל שורה. שורה לא נחתכת: מה שלא נכנס עובר לדף הבא. */
export function paginate(heights, avail) {
  const pages = [];
  let start = 0, used = 0;
  heights.forEach((h, i) => {
    if (i > start && used + h > avail) { pages.push([start, i]); start = i; used = 0; }
    used += h;
  });
  pages.push([start, heights.length]);
  // שורה או שתיים לבד בדף האחרון: עוברות אליו שורות מהדף שלפניו (כל עוד שם נשארות לפחות שלוש והכל נכנס)
  const last = pages.at(-1), prev = pages.at(-2);
  const height = (a, b) => sum(heights.slice(a, b));
  while (prev && last[1] - last[0] < 3 && prev[1] - prev[0] > 3 && height(prev[1] - 1, last[1]) <= avail) { prev[1]--; last[0]--; }
  return pages;
}

const SINGLE = [
  ...[10, 9.5, 9, 8.5].map(f => ['portrait', f, false]), ...[10, 9.5, 9, 8.5, 8].map(f => ['landscape', f, false]),
  ...[10, 9.5, 9, 8.5].map(f => ['portrait', f, true]), ...[9.5, 9, 8.5, 8].map(f => ['landscape', f, true]),
  ...[7.5, 7, 6.5].flatMap(f => [['landscape', f, false], ['landscape', f, true]]),
];
const SPLIT_FONTS = [9, 8.5, 8, 7.5];          // כשמחלקים לקבוצות אין סיבה לרדת לגופן הקטן ביותר

/** גובה שורת הכותרות (הערכה): בטבלת סדרים שתי שורות (יום, ומתחתיו הסדר) */
const headEstimate = (f, dated) => (dated ? 3 * f * SUB_SCALE * PT * 1.2 + 4 * vpad(f) : 2 * f * PT * 1.2 + 2 * vpad(f)) + 0.6;
const rowsPerPage = (box, f, dated) => Math.max(1, Math.floor((box.body - GEOM.safety - headEstimate(f, dated)) / rowHeight(f)));

/**
 * הפריסה של טבלה להדפסה.
 * @param {{ columns: {header: string, type?: string, width?: number, date?: string, short?: string, keep?: boolean}[], rows: any[][] }} sheet
 * @param {{ measure: (text: string, bold: boolean) => number, parseStatus?: Function, mode?: 'auto'|'full'|'weeks'|'summary', keep?: number[], ratio?: number, note?: string }} options
 *   mode: full / auto = כל העמודות; weeks = כל שבוע בקבוצת דפים משלו; summary = בלי עמודות הסדרים (רק האחוזים והפרטים)
 *   note: שורת הערה בתחתית כל דף (למשל שורת החישוב של הנוכחות), שתופסת מקום מהטבלה; ארוכה מרוחב הדף נשברת לשתי שורות
 */
export function planPrint(sheet, { measure, parseStatus = () => null, mode = 'auto', keep, ratio = GEOM.lhRatio, paper = 'a4', note: noteText = '' } = {}) {
  const { columns, rows } = sheet;
  // the note's width in mm in its own font (measure is at 10pt), with a little room for rounding
  const note = noteText ? measure(String(noteText), false) * (GEOM.notePt / 10) * 1.06 : 0;
  const kinds = columnKinds(columns, rows, parseStatus);
  const view = (v, i) => cellView(v, kinds[i], parseStatus);
  const dated = columns.map(c => isIso(c.date));
  const keepCols = [...new Set(keep ?? detectKeep(columns))].filter(i => i >= 0 && i < columns.length && !dated[i]).sort((a, b) => a - b);
  const keepSet = new Set(keepCols);
  const visible = columns.map((_, i) => i).filter(i => mode !== 'summary' || !dated[i]);
  const legend = visible.some(i => kinds[i] === 'status');
  const metrics = columnMetrics(columns, rows, kinds, view, keepSet, measure);
  const datesShown = [...new Set(visible.filter(i => dated[i]).map(i => columns[i].date))].sort();
  const weeks = new Set(datesShown.map(weekOf)).size;
  const hasDated = datesShown.length > 0;

  const finish = (orientation, fontPt, groups) => {
    const box = pageBox(orientation, { legend, ratio, paper, note });
    const out = groups.map((cols, g) => {
      const widths = fitWidths(metrics, cols, fontPt, box.tw, true) ?? cols.map(i => minW(metrics[i], fontPt) * box.tw / sum(cols.map(j => minW(metrics[j], fontPt))));
      const ds = cols.filter(i => dated[i]).map(i => columns[i].date).sort();
      const label = groups.length < 2 ? '' : ds.length ? `${mode === 'weeks' ? 'שבוע ' : 'סדרים '}${rangeLabel(ds[0], ds.at(-1))}` : hasDated ? 'סיכום' : `חלק ${g + 1} מתוך ${groups.length}`;
      return { cols, widths, label, dated: ds.length > 0 };
    });
    const estPages = sum(out.map(g => Math.max(1, Math.ceil(rows.length / rowsPerPage(box, fontPt, g.dated)))));
    return { orientation, fontPt, box, groups: out, kinds, view, keep: keepCols, legend, dated, mode, estPages };
  };

  // טבלה אחת ברוחב הדף (בשבוע־שבוע: רק כשיש שבוע אחד)
  if (!(mode === 'weeks' && weeks > 1)) {
    for (const [o, f, wrap] of SINGLE) {
      if (fitWidths(metrics, visible, f, pageBox(o, { legend, ratio, paper, note }).tw, wrap)) return finish(o, f, [visible]);
    }
  }

  // קבוצות עמודות: לכל כיוון וגודל גופן, כמה דפים יוצאים; גופן קטן יותר "עולה" קצת, כדי שלא יקטין בשביל דף אחד
  const keepIn = keepCols.filter(i => visible.includes(i));
  const rest = visible.filter(i => !keepSet.has(i));
  let best = null;
  for (const o of ['portrait', 'landscape']) {
    const box = pageBox(o, { legend, ratio, paper, note });
    for (const f of SPLIT_FONTS) {
      const C = box.tw - sum(keepIn.map(i => prefW(metrics[i], f)));
      if (C < box.tw * 0.3) continue;
      const width = cols => sum(cols.map(i => prefW(metrics[i], f)));
      // יחידות: עמודות של אותו שבוע יחד; כל עמודה אחרת לבד. שבוע רחב מדי מתפרק לימים, ויום רחב מדי לעמודות.
      let units = [];
      for (const i of rest) {
        const wk = dated[i] ? weekOf(columns[i].date) : null;
        const last = units.at(-1);
        if (wk && last?.week === wk) last.cols.push(i); else units.push({ week: wk, cols: [i] });
      }
      units = units.flatMap(u => {
        if (width(u.cols) <= C || !u.week) return [u];
        const days = [];
        for (const i of u.cols) { const last = days.at(-1); if (last && columns[last.cols[0]].date === columns[i].date) last.cols.push(i); else days.push({ week: u.week, cols: [i] }); }
        return days.flatMap(d => (width(d.cols) <= C ? [d] : d.cols.map(i => ({ week: u.week, cols: [i] }))));
      });
      if (units.some(u => width(u.cols) > C)) continue;
      let parts = [];
      if (mode === 'weeks') {
        // כל שבוע בקבוצה משלו, ומה שאינו סדרים (האחוזים והפרטים) בקבוצה לפניהם
        const runs = [];
        for (const u of units) { const last = runs.at(-1); if (last && last.week === u.week) last.units.push(u); else runs.push({ week: u.week, units: [u] }); }
        for (const run of runs) for (const idx of balancedPartition(run.units.map(u => width(u.cols)), C)) parts.push(idx.flatMap(k => run.units[k].cols));
      } else {
        parts = balancedPartition(units.map(u => width(u.cols)), C).map(idx => idx.flatMap(k => units[k].cols));
      }
      const groups = parts.map(cols => [...keepIn, ...cols]);
      const pages = sum(groups.map(g => Math.ceil(Math.max(1, rows.length) / rowsPerPage(box, f, g.some(i => dated[i])))));
      const score = pages * (1 + 0.08 * (9 - f)) * (o === 'landscape' ? 1.03 : 1);
      if (!best || score < best.score - 1e-9) best = { o, f, groups, score };
    }
  }
  if (best) return finish(best.o, best.f, best.groups);
  // עמודות הזיהוי רחבות מכדי להשאיר מקום: כל עמודה לבד, בגופן הקטן ביותר
  return finish('landscape', FONT.min, rest.length ? rest.map(i => [...keepIn, i]) : [visible]);
}

/** טבלה עם עמודות סדרים (date) לתקופה של יותר מחודש: מציעים לבחור איך להדפיס */
export function longPeriod(sheet, maxDays = 31) {
  const dates = sheet.columns.map(c => c.date).filter(isIso).sort();
  if (!dates.length) return null;
  const days = Math.round((Date.parse(dates.at(-1)) - Date.parse(dates[0])) / 86_400_000) + 1;
  return days > maxDays ? { days, slots: dates.length, from: dates[0], to: dates.at(-1) } : null;
}
