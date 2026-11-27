// Attendance PDF rendering, including A4 and US Letter layouts.
import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { hebrewParts, hebrewMonth, weekdayIndex, addDays } from '../public/hebrew.mjs';
import { calcLine } from './attendance.mjs';
import { parshaOf, isMotzash, MOTZASH_MARK } from './portal-card.mjs';
import { restDayText } from './rest-dates.mjs';

// ===== סידור שורה מימין לשמאל =====
// האלגוריתם הדו־כיווני של יוניקוד (UAX #9), בחלק שצריך כאן: פסקה מימין לשמאל, בלי סימני כיוון מפורשים.
// כך פסיק, נקודה וסוגריים ליד מספר או מילה באנגלית נכתבים במקום שהדפדפן היה כותב אותם.
const HEB = /[֐-׿יִ-ﭏ]/;
const NSM = /[֑-ׇֽֿׁׂﬞׅׄ]|\p{M}/u;
const OPEN = { '(': ')', '[': ']', '{': '}' };
const CLOSE = { ')': '(', ']': '[', '}': '{' };
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };

/** הסוג הדו־כיווני של תו: R עברית, L אותיות אחרות, EN ספרה, ES / ET / CS סימנים שליד מספרים, WS רווח, NSM ניקוד, ON כל השאר */
function bidiClass(ch) {
  if (NSM.test(ch)) return 'NSM';
  if (HEB.test(ch) || ch === '‏') return 'R';
  if (/\p{Nd}/u.test(ch)) return 'EN';
  if (ch === '+' || ch === '-' || ch === '−') return 'ES';
  if (/[#%°±‰‱′″‴]/.test(ch) || /\p{Sc}/u.test(ch)) return 'ET';
  if (/[,.:/  ]/.test(ch)) return 'CS';
  if (/\s/.test(ch)) return 'WS';
  if (/\p{L}/u.test(ch) || ch === '‎') return 'L';
  return 'ON';
}

/** הרמה של כל תו בפסקה מימין לשמאל: 1 (נכתב מימין לשמאל) או 2 (משמאל לימין: אנגלית ומספרים) */
export function bidiLevels(chars) {
  const n = chars.length;
  const t = chars.map(bidiClass);
  for (let i = 0; i < n; i++) if (t[i] === 'NSM') t[i] = i ? t[i - 1] : 'R';                                        // W1
  for (let i = 1; i < n - 1; i++) if ((t[i] === 'ES' || t[i] === 'CS') && t[i - 1] === 'EN' && t[i + 1] === 'EN') t[i] = 'EN';   // W4
  for (let i = 0; i < n; i++) {                                                                                       // W5
    if (t[i] !== 'ET') continue;
    let j = i;
    while (j < n && t[j] === 'ET') j++;
    if ((i > 0 && t[i - 1] === 'EN') || (j < n && t[j] === 'EN')) for (let k = i; k < j; k++) t[k] = 'EN';
    i = j - 1;
  }
  for (let i = 0; i < n; i++) if (t[i] === 'ES' || t[i] === 'ET' || t[i] === 'CS') t[i] = 'ON';                    // W6
  let strong = 'R';                                                                                                   // W7 (תחילת הפסקה: R)
  for (let i = 0; i < n; i++) { if (t[i] === 'L' || t[i] === 'R') strong = t[i]; else if (t[i] === 'EN' && strong === 'L') t[i] = 'L'; }
  const dir = x => (x === 'L' ? 'L' : x === 'R' || x === 'EN' ? 'R' : null);
  // N0: זוג סוגריים מקבל כיוון אחד: של מה שבתוכם, ואם בתוכם רק אנגלית, של מה שלפניהם
  const stack = [], pairs = [];
  for (let i = 0; i < n; i++) {
    if (t[i] !== 'ON') continue;
    if (OPEN[chars[i]]) { if (stack.length >= 63) break; stack.push(i); }
    else if (CLOSE[chars[i]]) {
      for (let k = stack.length - 1; k >= 0; k--) if (chars[stack[k]] === CLOSE[chars[i]]) { pairs.push([stack[k], i]); stack.length = k; break; }
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  for (const [o, c] of pairs) {
    let inside = null;
    for (let k = o + 1; k < c && inside !== 'R'; k++) inside = dir(t[k]) ?? inside;
    if (!inside) continue;
    let before = 'R';
    if (inside === 'L') for (let k = o - 1; k >= 0; k--) { if (dir(t[k])) { before = dir(t[k]); break; } }
    t[o] = t[c] = inside === 'L' && before === 'L' ? 'L' : 'R';
  }
  // N1, N2: רצף של סימנים ורווחים מקבל את הכיוון שמשני צדדיו כשהוא זהה, ואחרת מימין לשמאל
  for (let i = 0; i < n; i++) {
    if (t[i] !== 'ON' && t[i] !== 'WS') continue;
    let j = i;
    while (j < n && (t[j] === 'ON' || t[j] === 'WS')) j++;
    const a = i ? dir(t[i - 1]) : 'R', b = j < n ? dir(t[j]) : 'R';
    for (let k = i; k < j; k++) t[k] = a === b ? a : 'R';
    i = j - 1;
  }
  return t.map(x => (x === 'R' ? 1 : 2));                                                                             // I2
}

/**
 * סידור שורה בעברית לציור: רשימת קטעים לפי סדר התצוגה מימין לשמאל. כל קטע: { text, ltr }, ו־text הוא בדיוק מה שנמסר ל־pdfkit
 * (קטע של רווח אחד רק מקדם את המיקום). כל מילה נכתבת לבד, כי pdfkit מסדר כל מילה בנפרד: מילה שיש בה תו עברי הוא כותב
 * מימין לשמאל, וכל מילה אחרת משמאל לימין. לכן מילה מימין לשמאל שיש בה עברית נמסרת בסדר הלוגי, ומילה מימין לשמאל של סימנים
 * בלבד נמסרת הפוך. בקטע מימין לשמאל סוגריים מתהפכים (L4).
 */
export function rtlRuns(text) {
  return richRuns([{ text, style: null }]).map(({ text: t, ltr }) => ({ text: t, ltr }));
}

/**
 * The same ordering for a line of several styles (a bold word inside a regular line): segments [{ text, style }] in logical
 * order, out come the pieces in display order from right to left, each { text, ltr, style }. The whole line is ordered together,
 * so a number or a parenthesis takes its place by its neighbours whatever their style; a word is also cut where the style changes.
 */
export function richRuns(segments) {
  const chars = [], styles = [];
  for (const s of segments) for (const ch of String(s.text ?? '').replace(/[\t\n\r\f\v]/g, ' ')) { chars.push(ch); styles.push(s.style); }
  const levels = bidiLevels(chars);
  const out = [];
  for (let i = 0; i < chars.length;) {
    let j = i;
    while (j < chars.length && levels[j] === levels[i]) j++;
    const ltr = levels[i] === 2;
    // מילים ורווחים לפי הסדר הלוגי; ברצף משמאל לימין הסדר מימין לשמאל הוא ההפוך
    const tokens = [];
    for (let k = i; k < j;) {
      let m = k + 1;
      if (chars[k] !== ' ') while (m < j && chars[m] !== ' ' && styles[m] === styles[k]) m++;
      tokens.push({ w: chars.slice(k, m).map(ch => (ltr ? ch : MIRROR[ch] ?? ch)).join(''), style: styles[k] });
      k = m;
    }
    for (const { w, style } of ltr ? tokens.reverse() : tokens) out.push({ text: ltr || w === ' ' || HEB.test(w) ? w : [...w].reverse().join(''), ltr, style });
    i = j;
  }
  return out;
}

// ===== מה כתוב בתא, תאריכים ושמות (docs/pdf-design.md, סעיפים 6 ו־10) =====
/**
 * What a cell says, for every status a seder can have (src/portal-card.mjs, CODE_STATUS). A late is presence to the parents.
 * A cancelled seder is "–" like a seder with no register (the user, 2026-11-24); a seder whose register is still open is not shown.
 * A cell with no seder at all (the seder does not exist that day, or the student was not in the yeshiva then) stays empty.
 */
export const CELL_TEXT = Object.freeze({ present: 'נוכח', late: 'נוכח', absent: 'חסר', approved: 'אישור', none: '–', cancelled: '–', suspended: 'מושהה', open: '' });
export const NO_DATA_TEXT = '';
/** The legend's item for a suspended day, only when the period has at least one such cell (the user, 2026-11-24, word for word) */
export const SUSPENDED_LEGEND = 'מושהה – טרם הגיע או נסע לזמן ארוך. לא נכלל בחישוב';
export const cellText = status => CELL_TEXT[status] ?? CELL_TEXT.none;
/** the cells that count in "ללא רישום": every cell that shows "–" */
const NO_REGISTER = new Set(['none', 'cancelled']);

/** Hebrew typography in names typed with ASCII marks: נגלה אחה"צ -> נגלה אחה״צ, ג'ורג' -> ג׳ורג׳ */
const typo = s => String(s ?? '').replace(/(?<=[א-ת])"(?=[א-ת])/g, '״').replace(/(?<=[א-ת])'/g, '׳');
const DAY = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש״ק'];
const DAY_LONG = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת קודש'];
const monthOf = iso => hebrewParts(iso).month;                                 // "מרחשון", as the system writes it (public/hebrew.mjs)
const dayMonth = iso => `${hebrewParts(iso).dayText} ${monthOf(iso)}`;          // י״ב כסלו
const year = iso => hebrewParts(iso).yearText;                                  // תשפ״ז
const yearFull = iso => `ה׳${year(iso)}`;                                       // ה׳תשפ״ז
const KIND_TITLE = { daily: 'סיכום נוכחות יומי', weekly: 'סיכום נוכחות שבועי', monthly: 'סיכום נוכחות חודשי', custom: 'סיכום נוכחות' };

/** The subtitle under the title (section 4): by the kind of the summary and its days */
export function subtitleOf(kind, from, to) {
  if (from === to) return `יום ${DAY_LONG[weekdayIndex(from)]}, ${dayMonth(from)} ${yearFull(from)}`;
  const sameYear = year(from) === year(to);
  if (kind === 'monthly') {
    const m = hebrewMonth(from);
    const name = `חודש ${monthOf(from)} ${yearFull(from)}`;
    if (m.days[0] === from && m.days.at(-1) === to) return name;
    return m.days[0] === from ? `${name} (עד ${dayMonth(to)})` : `${name} (${dayMonth(from)} – ${dayMonth(to)})`;
  }
  if (kind === 'weekly' && weekdayIndex(from) === 0 && to <= addDays(from, 6)) {
    const span = sameYear ? `${dayMonth(from)} – ${dayMonth(to)} ${yearFull(to)}` : `${dayMonth(from)} ${yearFull(from)} – ${dayMonth(to)} ${yearFull(to)}`;
    const parsha = parshaOf(addDays(from, 6));
    return parsha ? `שבוע פרשת ${parsha} · ${span}` : `שבוע ${span}`;   // a holiday Shabbat has no parsha: the dates alone
  }
  return sameYear ? `מיום ${dayMonth(from)} עד יום ${dayMonth(to)} ${yearFull(to)}` : `מיום ${dayMonth(from)} ${yearFull(from)} עד יום ${dayMonth(to)} ${yearFull(to)}`;
}
/** The period in the student's line, short: "ה׳ כסלו – י״א כסלו"; a single day with its year, "י״ב כסלו תשפ״ז" */
export function periodOf(from, to) {
  if (from === to) return `${dayMonth(from)} ${year(from)}`;
  return year(from) === year(to) ? `${dayMonth(from)} – ${dayMonth(to)}` : `${dayMonth(from)} ${year(from)} – ${dayMonth(to)} ${year(to)}`;
}
/**
 * The day the file was made (New York), as the header and the footer say it: "יום ב׳ לפ׳ וישלח, י״ג כסלו ה׳תשפ״ז" in the header,
 * "יום ב׳, י״ג כסלו ה׳תשפ״ז" in the footer. On Shabbat and Yom Tov, and the day before them, both say it as src/rest-dates.mjs
 * does: "ערש״ק פ׳ וישלח, י״ז כסלו ה׳תשפ״ז", "מוצ״ש פ׳ וישלח, י״ח כסלו ה׳תשפ״ז", "מוצאי חג השבועות, ז׳ סיוון ה׳תשפ״ז".
 */
export function madeOn(at) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
  const rest = restDayText(day);
  if (rest) { const line = `${rest.text}, ${dayMonth(rest.date)} ${yearFull(rest.date)}`; return { header: line, footer: line }; }
  const w = weekdayIndex(day);
  const parsha = parshaOf(addDays(day, 6 - w));
  const date = `${dayMonth(day)} ${yearFull(day)}`;
  return { header: `יום ${DAY[w]}${parsha ? ` לפ׳ ${parsha}` : ''}, ${date}`, footer: `יום ${DAY[w]}, ${date}` };
}
/** The site in the footer: the portal's address without its scheme or a slash at the end ("parents.school.example") */
export const siteOf = url => String(url ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
/** The footer's line, before the page number (the user, 2026-11-25): "הופק ב{the date} באמצעות האתר {the site}" */
export const footerOf = (at, url) => { const site = siteOf(url); return `הופק ב${madeOn(at).footer}${site ? ` באמצעות האתר ${site}` : ''}`; };

// ===== הדף (docs/pdf-design.md, סעיף 3) =====
const MM = 72 / 25.4;
export const PAGE = { a4: { w: 210, h: 297 }, letter: { w: 215.9, h: 279.4 } };
const MARGIN = { top: 12, side: 15, bottom: 18 };   // mm
// Every rule is 0.75pt (one CSS pixel), as every rule of the approved samples (docs/decisions.md, "PDF בעיצוב החדש", 24.11):
// also THICK, the head row's rule, the rule over the total and over the student's line, which the spec once gave 1.2pt
// (Chromium drew them one pixel too; checked in every sample, 2026-11-25). SLOT: the room a rule takes in the layout.
const THIN = 0.75, THICK = 0.75;                    // pt
const SLOT = 0.75;
const LEADING = 1.35;
const BLACK = '#000000';
/** the letterhead: one image for each page size, at the same scale (9.4 px to a mm) and the same height (343 px) */
export const LETTERHEAD = { a4: { file: 'letterhead-a4.png', px: 1692 }, letter: { file: 'letterhead-letter.png', px: 1747 }, height: 343 };
const asset = name => readFileSync(new URL(name, import.meta.url));
let assets = null;
const load = () => (assets ??= {
  frank: asset('./fonts/FrankRuhlLibre-Regular.ttf'), times: asset('./fonts/Tinos-Regular.ttf'), timesBold: asset('./fonts/Tinos-Bold.ttf'),
  letterhead: { a4: asset(`../public/${LETTERHEAD.a4.file}`), letter: asset(`../public/${LETTERHEAD.letter.file}`) },
});

/**
 * @param {object} data
 * @param {{ name: string, firstName?: string, lastName?: string, kvutzaYear?: string|null }} data.student
 *   firstName: the full first name (first_name_full, or fullFirstName of first_name), never the display name; lastName apart from it.
 * @param {'daily'|'weekly'|'monthly'|'custom'} data.kind
 * @param {{ from: string, to: string, title?: string }} data.period
 * @param {any} data.attendance  התוצאה של buildAttendance לטווח הזה
 * @param {{ exams: any[] }|null} [data.grades]  ציונים בטווח (לא חובה)
 * @param {Record<string, string>|null} [data.hours]  a single day: the hours of each seder by its id ("07:30–09:00")
 * @param {{ kind: string, period: any, attendance: any, grades?: any, hours?: any }[]} [data.parts]
 *   כמה סיכומים באותו קובץ (למשל השבוע, ואחריו החודש שהסתיים באותו שבוע), כל אחד מעמוד חדש עם הראש המלא. בלעדיו: kind, period, attendance.
 * @param {'a4'|'letter'} [data.paper]
 * @param {Date} [data.generatedAt]  the moment the file is made; a summary that is sent: the moment it is sent
 * @param {string} [data.portalUrl]  the portal's address (settings.url), for the footer: "באמצעות האתר parents.school.example"
 * @returns {Promise<Buffer>}
 */
export function attendancePdf({ student, kind = 'weekly', period, attendance, grades = null, hours = null, parts = null, paper = 'a4', generatedAt = new Date(), portalUrl = '' }) {
  const list = (parts?.length ? parts : [{ kind, period, attendance, grades, hours }]).map(p => ({ grades: null, hours: null, ...p }));
  const a = load();
  const sheet = PAGE[paper] ? paper : 'a4';
  const W = PAGE[sheet].w * MM, H = PAGE[sheet].h * MM;
  const left = MARGIN.side * MM, right = W - MARGIN.side * MM, width = right - left;
  const top = MARGIN.top * MM, bottom = H - MARGIN.bottom * MM;
  const titleOf = k => KIND_TITLE[k] ?? KIND_TITLE.custom;
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false, bufferPages: true, font: null,
    info: { Title: `${list.map(p => titleOf(p.kind)).join(' ו')} · ${student.name}`, Author: 'Rishum Kvutza', Creator: 'האזור האישי' } });
  doc.registerFont('fr', a.frank);
  doc.registerFont('tr', a.times);
  doc.registerFont('tb', a.timesBold);
  const letterhead = doc.openImage(a.letterhead[sheet]);
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const made = madeOn(generatedAt);
  let y = 0;

  // ===== text =====
  // a style: { font: 'fr' (FrankRuhlLibre-Regular) | 'tr' (Times) | 'tb' (Times Bold), size (pt), bold (FrankRuhlLibre-Regular only: a faux bold, section 9) }
  const st = (size, more = {}) => ({ font: 'fr', size, ...more });
  const bold = s => ({ ...s, bold: true });
  const metrics = {};
  const metric = f => (metrics[f] ??= (doc.font(f), { asc: doc._font.ascender / 1000, desc: -doc._font.descender / 1000 }));
  const lineBox = s => (s.leading ?? LEADING) * s.size;
  /** the baseline in a line box that starts at boxTop: half the leading above the font's height, as a browser lays out a line */
  const baselineAt = (boxTop, s) => { const m = metric(s.font); return boxTop + (lineBox(s) - (m.asc + m.desc) * s.size) / 2 + m.asc * s.size; };
  // FrankRuhlLibre-Regular has no long dash (U+2014): a piece with a character it lacks is written in Tinos
  const hasGlyph = new Map();
  const frankHas = ch => { if (!hasGlyph.has(ch)) { doc.font('fr'); hasGlyph.set(ch, doc._font.font.hasGlyphForCodePoint(ch.codePointAt(0))); } return hasGlyph.get(ch); };
  const fontFor = (text, s) => (s.font === 'fr' && [...text].some(ch => ch !== ' ' && !frankHas(ch)) ? (s.bold ? 'tb' : 'tr') : s.font);
  // Glyph advances as in the approved samples: the browser that made them hints FrankRuhlLibre-Regular and Tinos, so at the sizes of
  // the body every advance is a whole pixel at the size in whole pixels, round(advance × ppem); a large size (the title) is not
  // hinted. Without it a line is up to 3% narrower than in the samples. pdfkit lays out a text once (cached), in thousandths of an
  // em; the hinted advance is put over it for the size being measured or drawn, so the width and the drawing agree.
  const hint = { px: 0, ppem: 0 };
  const hintedFonts = new WeakSet();
  function useFont(f, size) {
    doc.font(f).fontSize(size);
    const font = doc._font;
    if (!hintedFonts.has(font)) {
      hintedFonts.add(font);
      const layout = font.layout.bind(font);
      font.layout = (text, features) => {
        const run = layout(text, features, false);
        if (!hint.ppem) return run;
        const positions = run.positions.map(p => ({ ...p, xAdvance: Math.round(p.xAdvance / 1000 * hint.ppem) / hint.px * 1000 }));
        return { glyphs: run.glyphs, positions, advanceWidth: positions.reduce((sum, p) => sum + p.xAdvance, 0) };
      };
    }
    hint.px = size * 4 / 3;
    hint.ppem = Math.round(hint.px) <= 20 ? Math.round(hint.px) : 0;
  }
  // a style's letter spacing (the title, 0.2pt) comes after every character, as in a browser
  const widthOf = (text, s) => { useFont(fontFor(text, s), s.size); return doc.widthOfString(text) + (s.spacing ?? 0) * [...text].length; };
  /** one piece of text, its left end at x, on the baseline */
  function put(text, x, base, s) {
    const f = fontFor(text, s);
    const fake = s.bold && f === 'fr';
    useFont(f, s.size);
    doc.fillColor(BLACK);
    // a faux bold, as Word and Chromium make it: the glyphs filled and stroked, the stroke 0.04 of the size
    if (fake) doc.lineWidth(0.04 * s.size).strokeColor(BLACK);
    doc.text(text, x, base, { lineBreak: false, baseline: 'alphabetic', ...(s.spacing ? { characterSpacing: s.spacing } : {}), ...(fake ? { fill: true, stroke: true } : {}) });
  }
  const segs = (text, s) => [{ text: String(text ?? ''), style: s }];
  const runsOf = list2 => richRuns(list2).map(r => ({ ...r, w: widthOf(r.text, r.style) }));
  const widthOfSegs = list2 => runsOf(list2).reduce((sum, r) => sum + r.w, 0);
  /** one line of segments. align right: x is the right end; center: the middle; left: the left end */
  function drawSegs(list2, x, base, align = 'right') {
    const runs = runsOf(list2);
    const total = runs.reduce((sum, r) => sum + r.w, 0);
    let cx = align === 'center' ? x + total / 2 : align === 'left' ? x + total : x;
    for (const r of runs) { cx -= r.w; if (r.text !== ' ') put(r.text, cx, base, r.style); }
    return total;
  }
  /** a text that is written left to right as it is (hours: "07:30–09:00"), not ordered as a Hebrew line */
  function drawLtr(text, s, x, base, align) {
    const w = widthOf(text, s);
    put(text, align === 'center' ? x - w / 2 : align === 'left' ? x : x - w, base, s);
  }
  /** segments broken into lines of at most maxWidth, between words */
  function wrapSegs(list2, maxWidth) {
    const units = [[]];
    for (const s of list2) for (const p of String(s.text ?? '').split(/( )/)) { if (p === ' ') units.push([]); else if (p) units.at(-1).push({ text: p, style: s.style }); }
    const join = us => us.flatMap((u, i) => (i ? [{ text: ' ', style: us[i - 1].at(-1).style }, ...u] : u));
    const lines = [];
    let cur = [];
    for (const u of units.filter(x => x.length)) {
      if (cur.length && widthOfSegs(join([...cur, u])) > maxWidth) { lines.push(join(cur)); cur = [u]; } else cur.push(u);
    }
    if (cur.length) lines.push(join(cur));
    return lines.length ? lines : [[]];
  }
  /** a rule, its ends cut square at the points given */
  const rule = (x0, y0, x1, y1, w) => doc.moveTo(x0, y0).lineTo(x1, y1).lineWidth(w).lineCap('butt').strokeColor(BLACK).stroke();
  /** a rule across the content, as wide as a table with its outer rules (which are centred on the margins), and not a hair more */
  const hrule = (yc, w) => rule(left - THIN / 2, yc, right + THIN / 2, yc, w);

  // ===== pages =====
  /** a page that goes on with the same part: no letterhead, the content from the top margin (the table's head row repeats) */
  const nextPage = () => { doc.addPage({ size: [W, H], margin: 0 }); y = top; };
  const room = need => { if (y + need > bottom) { nextPage(); return false; } return true; };

  /** the head of a part (section 4): the letterhead, ב״ה, the date, the title, the subtitle and the student's line */
  function drawHead(part) {
    doc.addPage({ size: [W, H], margin: 0 });
    y = top;
    const lhH = width * LETTERHEAD.height / LETTERHEAD[sheet].px;
    doc.image(letterhead, left, y, { width, height: lhH });
    y += lhH + 3 * MM;
    const small = st(10.5);
    drawSegs(segs('ב״ה', small), right, baselineAt(y, small));
    y += lineBox(small);
    drawSegs(segs(made.header, small), right, baselineAt(y, small));
    y += lineBox(small) + 5 * MM;
    const title = { font: 'tb', size: 21, spacing: 0.2 };
    drawSegs(segs(titleOf(part.kind), title), left + width / 2, baselineAt(y, title), 'center');
    y += lineBox(title) + 1.5 * MM;
    const sub = { font: 'tr', size: 13.5 };
    drawSegs(segs(subtitleOf(part.kind, part.period.from, part.period.to), sub), left + width / 2, baselineAt(y, sub), 'center');
    y += lineBox(sub) + 5 * MM;
    // the student's line: the name at the right, the period in the middle, the group at the left, "קבוצה תשפ״ז" (spread as a flex row)
    const who = st(12);
    const first = typo(student.firstName || student.name), last = typo(student.lastName ?? '');
    const name = [{ text: 'שם התלמיד: ', style: who }, { text: first, style: bold(who) }, { text: ' שיחי׳', style: who }, ...(last ? [{ text: ' ', style: who }, { text: last, style: bold(who) }] : [])];
    const periodText = segs(periodOf(part.period.from, part.period.to), who);
    const group = student.kvutzaYear ? segs(`קבוצה ${typo(student.kvutzaYear).replace(/^קבוצה\s+/, '')}`, who) : null;
    const inner = width - 2 * MM;
    const [nW, pW, gW] = [widthOfSegs(name), widthOfSegs(periodText), group ? widthOfSegs(group) : 0];
    const oneRow = nW + pW + gW + 12 <= inner;
    hrule(y + SLOT / 2, THICK);
    y += SLOT + 2.2 * MM;
    if (oneRow) {
      const gap = (inner - nW - pW - gW) / 2;
      const base = baselineAt(y, who);
      drawSegs(name, right - MM, base);
      drawSegs(periodText, right - MM - nW - gap, base);
      if (group) drawSegs(group, left + MM, base, 'left');
      y += lineBox(who);
    } else {
      // a long name: the name alone, and under it the period at the right and the group at the left
      drawSegs(fit(name, inner), right - MM, baselineAt(y, who));
      y += lineBox(who);
      const base = baselineAt(y, who);
      drawSegs(periodText, right - MM, base);
      if (group) drawSegs(fit(group, inner - pW - 12), left + MM, base, 'left');
      y += lineBox(who);
    }
    y += 2.2 * MM;
    hrule(y + SLOT / 2, THIN);
    y += SLOT + 6 * MM;
  }
  /** segments cut with "…" to fit maxWidth */
  function fit(list2, maxWidth) {
    let out = list2.map(s => ({ ...s }));
    while (widthOfSegs(out) > maxWidth && out.some(s => s.text.length > 1)) {
      const last = out.findLastIndex(s => s.text.replace(/…$/, '').trim().length > 0);
      if (last < 0) break;
      out[last].text = `${out[last].text.replace(/…$/, '').slice(0, -1).trimEnd()}…`;
      out = out.filter((s, i) => i <= last);
    }
    return out;
  }

  /** a section heading (section 5): Tinos Bold 12.5pt at the right, a thin rule 1 mm under it, then 2 mm */
  const H2 = { font: 'tb', size: 12.5 };
  const headingHeight = lineBox(H2) + 1 * MM + SLOT + 2 * MM;
  function heading(text, keepWith = 0) {
    room(headingHeight + keepWith);
    drawSegs(segs(text, H2), right, baselineAt(y, H2));
    y += lineBox(H2) + 1 * MM;
    hrule(y + SLOT / 2, THIN);
    y += SLOT + 2 * MM;
  }

  /**
   * A section with its table (sections 5 and 7). cols: [{ head, align: 'right'|'center', mm?: a fixed width }]; the other columns
   * share the rest by their widest content, as a browser lays out a table. rows: [{ cells: [cell], total? } | { week: text }];
   * a cell: segments, or { ltr: text } for a text written left to right as it is, or null (an empty cell).
   * body: the style of the cells, pad: [vertical, horizontal] in mm. The heading stays with the head row and the first row; the
   * head row repeats at the top of every page; a row never breaks between pages, and a week row does not stay alone at the bottom.
   */
  function table({ title, cols, rows, body, pad }) {
    const head = bold(st(10.5)), headPad = [1.3 * MM, 2 * MM];
    const [padV, padH] = [pad[0] * MM, pad[1] * MM];
    const week = { font: 'tb', size: 10 };
    const cellSegs = c => (c == null ? [] : c.ltr != null ? null : c);
    // a stacked cell ({ stack: [segments, segments] }): one line under the other, each in the style of its first segment and
    // never wrapped (the mark of a seder of מוצאי שבת, and "מוצ״ש" small under it)
    const stackHeight = c => c.stack.reduce((sum, ln) => sum + lineBox(ln[0]?.style ?? body), 0);
    const cellWidth = c => (c == null ? 0 : c.ltr != null ? widthOf(c.ltr, body) : c.stack ? Math.max(...c.stack.map(widthOfSegs)) : widthOfSegs(c));
    // the widths of the columns
    const natural = cols.map((col, i) => Math.max(widthOfSegs(segs(col.head, head)) + 2 * headPad[1], ...rows.filter(r => r.cells).map(r => cellWidth(r.cells[i]) + 2 * padH)));
    const fixed = cols.reduce((sum, col) => sum + (col.mm ? col.mm * MM : 0), 0);
    const autoSum = cols.reduce((sum, col, i) => sum + (col.mm ? 0 : natural[i]), 0);
    const widths = cols.map((col, i) => (col.mm ? col.mm * MM : natural[i] * (width - fixed) / (autoSum || 1)));
    const edges = [right];
    for (const w of widths) edges.push(edges.at(-1) - w);
    edges[edges.length - 1] = left;
    const verticals = (y0, y1) => { for (const x of edges) rule(x, y0, x, y1, THIN); };
    const textIn = (c, i, boxTop, boxH, s, p) => {
      const x1 = edges[i], x0 = edges[i + 1];
      const align = cols[i].align ?? 'center';
      const x = align === 'right' ? x1 - p : (x0 + x1) / 2;
      if (c?.ltr != null) { drawLtr(c.ltr, s, x, baselineAt(boxTop + (boxH - lineBox(s)) / 2, s), align); return; }
      if (c?.stack) {
        let ly = boxTop + (boxH - stackHeight(c)) / 2;
        for (const ln of c.stack) { const ls = ln[0]?.style ?? s; drawSegs(ln, x, baselineAt(ly, ls), align); ly += lineBox(ls); }
        return;
      }
      const lines = wrapSegs(cellSegs(c) ?? [], x1 - x0 - 2 * p);
      const start = boxTop + (boxH - lines.length * lineBox(s)) / 2;
      lines.forEach((ln, k) => drawSegs(ln, x, baselineAt(start + k * lineBox(s), s), align));
    };
    const lineCount = (c, i) => (c?.ltr != null || c == null ? 1 : wrapSegs(c, widths[i] - 2 * padH).length);
    const cellHeight = (c, i) => (c?.stack ? stackHeight(c) : lineCount(c, i) * lineBox(body));
    // every row: its content, then the slot of the rule under it (the table's top rule has a slot of its own)
    const headH = lineBox(head) + 2 * headPad[0];
    const drawHeadRow = () => {
      const y0 = y;
      hrule(y0 + SLOT / 2, THIN);
      cols.forEach((col, i) => textIn(segs(col.head, head), i, y0 + SLOT + headPad[0], lineBox(head), head, headPad[1]));
      y = y0 + SLOT + headH;
      verticals(y0 + SLOT / 2, y + SLOT / 2);
      hrule(y + SLOT / 2, THICK);
      y += SLOT;
    };
    const contentHeight = r => (r.week ? 2.2 * MM + lineBox(week) + 1 * MM : Math.max(...r.cells.map(cellHeight)) + 2 * padV);
    const rowHeight = r => contentHeight(r) + SLOT;
    heading(title, SLOT + headH + SLOT + (rows[0] ? rowHeight(rows[0]) : 0) + (rows[0]?.week && rows[1] ? rowHeight(rows[1]) : 0));
    drawHeadRow();
    rows.forEach((r, n) => {
      const need = rowHeight(r) + (r.week && rows[n + 1] ? rowHeight(rows[n + 1]) : 0);
      if (y + need > bottom) { nextPage(); drawHeadRow(); }
      const y0 = y, h = contentHeight(r);
      if (r.week) {
        // a week row: no rules at the sides, Tinos Bold 10pt at the right, 2.2 mm above it
        drawSegs(segs(r.week, week), right - 1.5 * MM, baselineAt(y0 + 2.2 * MM, week));
      } else {
        const s = r.total ? bold(body) : body;
        r.cells.forEach((c, i) => textIn(r.total && (c == null || Array.isArray(c)) ? (c ?? []).map(x => ({ ...x, style: bold(x.style) })) : c, i, y0 + padV, h - 2 * padV, s, padH));
        verticals(y0 - SLOT / 2, y0 + h + SLOT / 2);
      }
      y = y0 + h;
      hrule(y + SLOT / 2, THIN);
      if (r.total) hrule(y0 - SLOT / 2, THICK);
      y += SLOT;
    });
  }

  /**
   * The legend and the calculation line (section 8): 9.5pt, 2 mm under the table, each in lines as wide as the page.
   * motzash: the table of days marks a seder of מוצאי שבת ("מוצ״ש" under its mark), so the legend says which seder it is and
   * where it counts, by the names in the settings: "מוצ״ש – נגלה מוצ״ש, נספר בנגלה אחה״צ". Without such a row, no item.
   */
  function legend(att, days, withKey = true, gap = 2 * MM, { motzash = false } = {}) {
    const s = st(9.5);
    const suspended = days.some(d => d.sessions.some(x => x.status === 'suspended'));
    const columnName = id => typo((att.sedarim ?? []).find(b => b.id === id)?.name ?? '');
    const motzashItems = motzash ? [...new Set(days.flatMap(d => d.sessions.filter(isMotzash)
      .map(x => { const col = columnName(x.bucket); return `${MOTZASH_MARK} – ${typo(x.name)}${col ? `, נספר ב${col}` : ''}`; })))] : [];
    const items = [...motzashItems, ...(suspended ? [SUSPENDED_LEGEND] : [])].map(t => ` · ${t}`).join('');
    const key = [{ text: 'מקרא:', style: bold(s) }, { text: ' נוכח · ', style: s }, { text: 'חסר', style: bold(s) },
      { text: ` · אישור – היעדרות באישור המשגיח · – לא התקיים רישום בסדר${items}.`, style: s }];
    const calc = calcLine(att.rules, { audience: 'parents' });
    const lines = [...(withKey ? wrapSegs(key, width) : []), ...wrapSegs([{ text: calc.label, style: bold(s) }, { text: ` ${calc.text}`, style: s }], width)];
    y += gap;
    room(lines.length * lineBox(s));
    for (const ln of lines) { drawSegs(ln, right, baselineAt(y, s)); y += lineBox(s); }
  }

  const cell = (sessions, s) => sessions.flatMap((x, i) => [...(i ? [{ text: ' / ', style: s }] : []), { text: cellText(x.status), style: x.status === 'absent' ? bold(s) : s }]);
  const daysOf = att => [...(att.days ?? [])].sort((u, v) => (u.date < v.date ? -1 : 1))
    .map(d => ({ ...d, sessions: d.sessions.filter(x => cellText(x.status) !== '') })).filter(d => d.sessions.length);

  /** one day (section 5, daily): the sedarim of the day with their hours, and the day's percentage */
  function drawDay(part, att) {
    const days = daysOf(att);
    const s = st(12);
    const rows = (days[0]?.sessions ?? []).map(x => ({ cells: [segs(typo(x.name), s), part.hours?.[x.sederId] ? { ltr: part.hours[x.sederId] } : null, cell([x], s)] }));
    table({ title: 'נוכחות בסדרי היום', cols: [{ head: 'סדר', align: 'right' }, { head: 'שעות' }, { head: 'נוכחות' }], rows, body: s, pad: [2, 2] });
    const o = att.overall ?? {};
    const big = st(12.5);
    const line = o.of
      ? [{ text: 'אחוז הנוכחות ביום זה: ', style: big }, { text: `${o.percent}%`, style: bold(big) }, { text: ` (${o.attended} מתוך ${o.of} הסדרים שנכללו בחישוב)`, style: big }]
      : [{ text: 'אחוז הנוכחות ביום זה: ', style: big }, { text: '—', style: bold(big) }, { text: ' (אין ביום זה סדרים שנכללו בחישוב)', style: big }];
    y += 3 * MM;
    for (const ln of wrapSegs(line, width)) { room(lineBox(big)); drawSegs(ln, right, baselineAt(y, big)); y += lineBox(big); }
    legend(att, days, true, big.size);   // a paragraph's 1em under the line (12.5pt), as in the sample
  }
  /** a period with no register at all (section 5a): this sentence instead of the tables, and after it the calculation line alone */
  function empty() {
    const s = st(11.5);
    room(lineBox(s));
    drawSegs(segs('בתקופה הזו לא התקיים רישום נוכחות.', s), right, baselineAt(y, s));
    y += lineBox(s);
  }

  /** a period of several days (sections 5 and 7): the summary by seder, the days, and the legend */
  function drawPeriod(part, att) {
    const sedarim = att.sedarim ?? [];
    const days = daysOf(att);
    // the summary by seder: present (with every late), absent, approved, no register, and the percentage
    const s = st(11.5);
    const noRegister = bucket => days.reduce((n, d) => n + d.sessions.filter(x => NO_REGISTER.has(x.status) && (bucket == null || x.bucket === bucket)).length, 0);
    const pct = x => (x?.percent == null ? '—' : `${x.percent}%`);
    const line = (label, x, bucket) => [segs(label, bold(s)), segs(x?.present ?? 0, s), segs(x?.absent ?? 0, s), segs(x?.approved ?? 0, s), segs(x?.none ?? noRegister(bucket), s), segs(pct(x), s)];
    table({ title: 'סיכום לפי סדרים', cols: SUMMARY_COLUMNS.map((head, i) => ({ head, align: i ? 'center' : 'right' })), body: s, pad: [1.3, 2],
      rows: [...sedarim.map(b => ({ cells: line(typo(b.name), att.bySeder?.[b.id], b.id) })), { cells: line('סך הכל', att.overall, null), total: true }] });
    y += 6 * MM;
    // the days: a row for every day that has a seder, a column for every summary column (a seder of מוצאי שבת in its bucket,
    // its mark with "מוצ״ש" small under it: plan 4.4 R2, as the portal shows it). A Saturday whose seder of מוצאי שבת was
    // planned has its row even with no register ("–"), because buildAttendance gives it.
    const d = st(10.5);
    const small = st(7.5, { leading: 1 });
    const dayCell = (date, list) => { const c = cell(list, d); return list.some(isMotzash) ? { stack: [c, segs(MOTZASH_MARK, small)] } : c; };
    const weeks = part.kind === 'monthly' || part.kind === 'custom';
    const rows = [];
    let lastWeek = null;
    for (const day of days) {
      const sunday = addDays(day.date, -weekdayIndex(day.date));
      if (weeks && sunday !== lastWeek) {
        const parsha = parshaOf(addDays(sunday, 6));
        rows.push({ week: parsha ? `שבוע פרשת ${parsha}` : `שבוע ${dayMonth(sunday)} – ${dayMonth(addDays(sunday, 6))}` });
        lastWeek = sunday;
      }
      const w = weekdayIndex(day.date);
      rows.push({ cells: [segs(w === 6 ? 'מוצ״ש' : DAY[w], d), segs(dayMonth(day.date), d), ...sedarim.map(b => dayCell(day.date, day.sessions.filter(x => x.bucket === b.id)))] });
    }
    table({ title: 'פירוט לפי ימים', cols: [{ head: 'יום', mm: 12 }, { head: 'תאריך', align: 'right', mm: 25 }, ...sedarim.map(b => ({ head: typo(b.name) }))], rows, body: d, pad: [1, 1.5] });
    legend(att, days, true, 2 * MM, { motzash: true });
  }

  /** the grades of the period (section 5), when there are any: a table in the same style */
  function drawGrades(part) {
    const p = part.period;
    const exams = (part.grades?.exams ?? []).filter(e => e.grade != null && e.date >= p.from && e.date <= p.to);
    if (!exams.length) return;
    const s = st(11.5);
    y += 6 * MM;
    table({ title: 'ציוני מבחנים', cols: [{ head: 'מבחן', align: 'right' }, { head: 'תאריך' }, { head: 'ציון' }], body: s, pad: [1.3, 2],
      rows: exams.map(e => ({ cells: [segs(typo(e.title), s), segs(dayMonth(e.date), s), { ltr: e.maxGrade == null || e.maxGrade === 100 ? String(e.grade) : `${e.grade}/${e.maxGrade}` }] })) });
  }

  const REGISTERED = new Set(['present', 'late', 'absent', 'approved']);
  for (const part of list) {
    const att = part.attendance ?? {};
    drawHead(part);
    const days = daysOf(att);
    if (!days.some(d => d.sessions.some(x => REGISTERED.has(x.status)))) { empty(); legend(att, days, false); }
    else if (part.period.from === part.period.to) drawDay(part, att); else drawPeriod(part, att);
    drawGrades(part);
  }

  // the footer of every page (section 9), now that the number of pages is known
  const pages = doc.bufferedPageRange();
  const foot = st(8);
  const footer = footerOf(generatedAt, portalUrl);
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    const ly = H - 9.8 * MM;
    rule(left, ly, right, ly, THIN);
    drawSegs(segs(`${footer}  ·  עמוד ${i + 1} מתוך ${pages.count}`, foot), left + width / 2, ly + 3.85 * MM, 'center');
  }
  doc.end();
  return done;
}

/** The columns of the summary by seder, exactly (section 7): no "איחור" and no "התקיימו" */
export const SUMMARY_COLUMNS = Object.freeze(['סדר', 'נוכח', 'חסר', 'באישור', 'ללא רישום', 'אחוז נוכחות']);
