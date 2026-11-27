// ערוץ התלמידים: התקופה שהתלמיד שאל עליה, מתוך טקסט ההודעה (ואם אין בה, מההודעות הקודמות בשיחה).
// הקוד מוצא את התקופה, והנתונים המפורטים שלה נכנסים לבלוק "התקופה שנשאלה" (כמו ה־period של הבוט הישן):
// תאריך (כ״א חשון, 21/11, 2026-11-21, אתמול, יום שני), טווח (מ... עד ..., בין ... ל..., since / from ... to),
// חודש עברי בשמו (בחודש תשרי, בכסלו, Cheshvan), חודש לועזי (November), שבוע של פרשה (שבוע פרשת חיי שרה),
// ו־N הימים האחרונים. בלי פנייה לרשת: הפרשות מ־@hebcal/core, התאריכים העבריים מ־public/hebrew.mjs.
import { getSedra, HDate, Locale } from '@hebcal/core';
import { addDays } from './schedule.mjs';
import { hebrewDate, hebrewParts, hebrewMonth } from '../public/hebrew.mjs';

const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const short = iso => hebrewDate(iso, { style: 'short' });
const weekdayOf = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();
const validIso = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
/** מילה מנורמלת: בלי ניקוד וגרשיים, אותיות סופיות כרגילות, אותיות לטיניות קטנות */
const norm = w => String(w ?? '').replace(/[֑-ׇ]/g, '').replace(/["״׳'`’‘”“]/g, '').toLowerCase().replace(/[ךםןףץ]/g, c => FINALS[c]);
/** כתיב חסר או מלא: בלי ו' ו־י' ובלי רווחים */
const loose = w => norm(w).replace(/[וי\s]/g, '');
const PREFIX = /^[ובמלה]{1,2}/;

const LETTER = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ל': 30 };
const gem = s => { const v = [...s].reduce((n, c) => n + (LETTER[c] ?? 1000), 0); return v >= 1 && v <= 30 ? v : null; };
/** יום בחודש מתוך המילה כפי שנכתבה: כ״א, ה׳, 21, כא, ובתחילית: בכ״א, מה׳, ב־21. מחזיר { day, prefix } או null */
function dayOf(raw) {
  const t = String(raw).replace(/[֑-ׇ]/g, '').replace(/[.,]$/, '');
  let m = /^([ובמלה]{0,2})([א-ת])["״]([א-ת])$/.exec(t);
  if (m) { const day = gem(m[2] + m[3]); return day ? { day, prefix: m[1] } : null; }
  m = /^([ובמלה]{0,2})([א-ת])['׳]$/.exec(t);
  if (m) { const day = gem(m[2]); return day ? { day, prefix: m[1] } : null; }
  m = /^([ובמלה]{0,2})(\d{1,2})$/.exec(t);
  if (m) { const day = Number(m[2]); return day >= 1 && day <= 30 ? { day, prefix: m[1] } : null; }
  m = /^[א-ת]{1,2}$/.exec(t);
  if (m) { const day = gem(t); return day ? { day, prefix: '' } : null; }
  m = /^([ובמלה])([א-ת]{1,2})$/.exec(t);
  if (m) { const day = gem(m[2]); return day ? { day, prefix: m[1] } : null; }
  return null;
}

// ===== חודשים =====
// מפתח חודש = השם בכתיב "loose" (חשוון = חשון = מרחשוון); אדר א׳ / ב׳ נחשבים "אדר" כשלא צוין איזה
const HEB_MONTHS = { תשרי: 'תשר', חשון: 'חשנ', חשוון: 'חשנ', מרחשון: 'חשנ', מרחשוון: 'חשנ', כסלו: 'כסל', כסליו: 'כסל', טבת: 'טבת', שבט: 'שבט', אדר: 'אדר', ניסן: 'נסנ', אייר: 'אר', סיון: 'סנ', סיוון: 'סנ', תמוז: 'תמז', אב: 'אב', אלול: 'אלל' };
const HEB_MONTH_KEYS = new Map(Object.entries(HEB_MONTHS).map(([k, v]) => [norm(k), v]));
const RISKY = new Set(['אב', 'אדר', 'שבט'].map(norm));   // גם מילים רגילות: רק אחרי "חודש", אחרי יום בחודש או עם תחילית
const EN_MONTHS = { tishrei: 'תשר', tishri: 'תשר', cheshvan: 'חשנ', heshvan: 'חשנ', marcheshvan: 'חשנ', chesvan: 'חשנ', kislev: 'כסל', kislef: 'כסל', teves: 'טבת', tevet: 'טבת', teveth: 'טבת',
  shevat: 'שבט', shvat: 'שבט', adar: 'אדר', nisan: 'נסנ', nissan: 'נסנ', iyar: 'אר', iyyar: 'אר', sivan: 'סנ', tamuz: 'תמז', tammuz: 'תמז', av: 'אב', elul: 'אלל' };
const GREG = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const GREG_HE = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'].map(norm);
// the calendar writes the month "מרחשון" (public/hebrew.mjs): the same key as "חשון" / "חשוון" typed in a question
const monthKeyOfDate = iso => loose(hebrewParts(iso).month).replace(/^אדר[אב]$/, 'אדר').replace(/^מרחשנ$/, 'חשנ');
/** a parasha's name as the system writes it: "לך־לך" with its maqaf (the user, 2026-11-24; a question may still say "לך לך") */
const shownParasha = name => (name === 'לך לך' ? 'לך־לך' : name);
/** מפתח חודש עברי מתוך מילה (עם תחילית אפשרית): { key, prefix } או null */
function hebMonth(n) {
  if (HEB_MONTH_KEYS.has(n)) return { key: HEB_MONTH_KEYS.get(n), prefix: '', word: n };
  const m = PREFIX.exec(n);
  if (m) for (let k = 1; k <= m[0].length; k++) { const w = n.slice(k); if (w.length > 1 && HEB_MONTH_KEYS.has(w)) return { key: HEB_MONTH_KEYS.get(w), prefix: n.slice(0, k), word: w }; }
  return null;
}

/** התאריך האחרון (עד limit) שבו חל day בחודש העברי key */
function hebrewDayIso(day, key, limit) {
  for (let k = 0; k <= 420; k++) {
    const d = addDays(limit, -k);
    if (hebrewParts(d).day === day && monthKeyOfDate(d) === key) return d;
  }
  return null;
}
/** החודש העברי האחרון בשם הזה שהתחיל עד today */
function hebrewMonthRange(key, today) {
  for (let k = 0; k <= 420; k++) {
    const d = addDays(today, -k);
    if (monthKeyOfDate(d) === key) { const m = hebrewMonth(d); return { from: m.days[0], to: m.days.at(-1), name: hebrewParts(d).month }; }
  }
  return null;
}
function gregorianMonthRange(m, today) {
  let y = Number(today.slice(0, 4));
  if (m + 1 > Number(today.slice(5, 7))) y -= 1;
  return { from: `${y}-${String(m + 1).padStart(2, '0')}-01`, to: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10) };
}

// ===== פרשות =====
const PARASHA_CACHE = new Map();
/** שלד של שם באנגלית (Toldos = Toldot, Chayei Sarah = Chayei Sara) */
const skeleton = s => String(s).toLowerCase().replace(/[^a-z]/g, '').replace(/s$/, 't').replace(/[aeiouyh]/g, '');
/** הפרשות של השבתות מכשנה וחצי אחורה ועד שבועיים קדימה: [{ shabbat, label, exact, he: [loose], en: [שלד] }], מהחדשה לישנה */
export function parashaTable(today) {
  if (PARASHA_CACHE.has(today)) return PARASHA_CACHE.get(today);
  const out = [];
  const sat = addDays(today, 6 - weekdayOf(today) + 7);
  const years = new Map();
  for (let i = 0; i < 80; i++) {
    const shabbat = addDays(sat, -7 * i);
    try {
      const hd = new HDate(new Date(`${shabbat}T12:00:00Z`));
      const y = hd.getFullYear();
      if (!years.has(y)) years.set(y, getSedra(y, false));
      const r = years.get(y).lookup(hd);
      if (r.chag || !r.parsha?.length) continue;
      const he = r.parsha.map(p => String(Locale.gettext(p, 'he')).replace(/־/g, ' ').replace(/[֑-ׇ]/g, '').replace(/\s+/g, ' ').trim());
      out.push({ shabbat, label: he.map(shownParasha).join('-'), exact: he.map(h => norm(h).replace(/\s/g, '')), he: he.map(loose), en: r.parsha.map(skeleton) });
    } catch { /* שנה בלי לוח פרשות */ }
  }
  if (PARASHA_CACHE.size > 20) PARASHA_CACHE.clear();
  PARASHA_CACHE.set(today, out);
  return out;
}
const PARASHA_WORDS = new Set(['פרשת', 'פרשה', 'בפרשת', 'לפרשת', 'מפרשת', 'ופרשת', 'פ'].map(norm));
const PARASHA_EN = new Set(['parsha', 'parshas', 'parshat', 'parasha', 'parashat', 'parashas', 'parshah', 'sedra', 'shabbos', 'shabbat']);

// ===== פירוק הטקסט =====
function tokens(text) {
  const t = String(text ?? '').replace(/[​-‏‪-‮⁦-⁩]/g, '')
    .replace(/(^|[\s(])([ובמלה]{1,2})[-־–](?=\d)/g, '$1$2')   // "מ־1/11", "ב-10": התחילית נצמדת למספר
    .replace(/(\D)-(?=\D)/g, '$1 ')                       // מקף בין מילים (לא בתאריך 2026-11-03)
    .replace(/[־–—]/g, ' ');
  return t.split(/[\s,;:!?()[\]{}]+/).map(raw => raw.replace(/\.+$/, '')).filter(Boolean).map(raw => ({ raw, n: norm(raw) }));
}

const FROM_WORDS = new Set(['מ', 'מן', 'from', 'since', 'מאז', 'החל', 'starting', 'מתחילת'].map(norm));
const TO_WORDS = new Set(['עד', 'ועד', 'until', 'till', 'to', 'through', 'thru', 'ל', 'and'].map(norm));
const RELATIVE = new Map([['היום', 0], ['הבוקר', 0], ['הערב', 0], ['today', 0], ['tonight', 0], ['אתמול', -1], ['אמש', -1], ['yesterday', -1], ['שלשום', -2], ['מחר', 1], ['tomorrow', 1]].map(([w, n]) => [norm(w), n]));
const RELATIVE_WORD = { 0: 'היום', '-1': 'אתמול', '-2': 'שלשום', 1: 'מחר' };
const EN_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const LAST_WORDS = new Set(['שעבר', 'הקודם', 'last', 'previous'].map(norm));
const dayLabel = d => `${short(d)} (יום ${DAY_NAMES[weekdayOf(d)]})`;
const bare = label => label.replace(/ \(.*$/, '');

/**
 * כל התקופות שבטקסט אחד (עד שלוש). today = התאריך של היום (ISO); yearStart = תחילת הרישום (ל"מתחילת השנה").
 * @returns {{ from: string, to: string, label: string }[]}
 */
export function periodsIn(text, today, yearStart = null) {
  const tk = tokens(text);
  const latin = /[a-z]/i.test(String(text)) && !/[א-ת]/.test(String(text));
  const limit = addDays(today, 60);                     // תאריך בלי שנה: המופע האחרון עד חודשיים קדימה (גם שאלה על אישור למחר)
  const specs = [];
  const used = new Set();
  const free = (i, j = i) => { for (let k = i; k <= j; k++) if (used.has(k) || k >= tk.length) return false; return true; };
  const add = (i, j, from, to, label, prefix = '', kind = 'date', name = null) => {
    if (!from || !to) return;
    specs.push({ i, j, from: from <= to ? from : to, to: from <= to ? to : from, label, prefix, kind, name: name ?? bare(label) });
    for (let k = i; k <= j; k++) used.add(k);
  };

  // 1. שבוע של פרשה: "פרשת חיי שרה", "שבוע פרשת וירא", "בשבוע של לך לך", "parshas Toldos"
  const table = parashaTable(today);
  for (let i = 0; i < tk.length; i++) {
    const w = tk[i].n;
    const next = tk[i + 1]?.n;
    const he = PARASHA_WORDS.has(w) || (['שבוע', 'בשבוע', 'לשבוע', 'משבוע'].includes(w) && next && !PARASHA_WORDS.has(next));
    const en = PARASHA_EN.has(w) || (w === 'week' && next === 'of');
    if (!he && !en) continue;
    let start = i + (w === 'week' ? 2 : 1);
    if (tk[start]?.n === 'של') start += 1;
    let hit = null;
    const rows = table.filter(row => addDays(row.shabbat, -6) <= addDays(today, 7));
    for (const pass of ['exact', 'loose']) {
      for (let len = 3; len >= 1 && !hit; len--) {
        const parts = tk.slice(start, start + len);
        if (parts.length < len) continue;
        const heExact = parts.map(p => p.n.replace(/[^א-ת]/g, '')).join('');
        const heLoose = loose(heExact);
        const enName = skeleton(parts.map(p => p.n).join(''));
        hit = rows.map(row => ({ row, len })).find(({ row }) => (pass === 'exact'
          ? (heExact && row.exact.includes(heExact)) || (enName.length > 1 && row.en.includes(enName))
          : heLoose.length >= 3 && row.he.includes(heLoose))) ?? null;
      }
      if (hit) break;
    }
    if (!hit) continue;
    const sunday = addDays(hit.row.shabbat, -6);
    add(i, start + hit.len - 1, sunday, hit.row.shabbat, `שבוע פרשת ${hit.row.label}: מיום ראשון ${short(sunday)} עד שבת ${short(hit.row.shabbat)}`, '', 'week', `שבוע פרשת ${hit.row.label}`);
    i = start + hit.len - 1;
  }

  // 2. N הימים האחרונים: "10 הימים האחרונים", "בשבועיים האחרונים", "last 10 days"
  for (let i = 0; i < tk.length; i++) {
    if (!free(i)) continue;
    const w = tk[i].n.replace(/^ב/, '');
    const unit = (tk[i + 1]?.n ?? '').replace(/^ה/, '');
    let days = null, end = i;
    if (/^\d{1,3}$/.test(w) && ['ימימ', 'יומ', 'days'].includes(unit)) { days = Number(w); end = i + 1; }
    else if (/^\d{1,2}$/.test(w) && ['שבועות', 'weeks'].includes(unit)) { days = Number(w) * 7; end = i + 1; }
    else if (['שבועיימ', 'השבועיימ'].includes(w)) days = 14;
    else if (['חודשיימ', 'החודשיימ'].includes(w)) days = 60;
    if (!days || days > 400) continue;
    const near = tk.slice(Math.max(0, i - 2), end + 3).map(x => x.n);
    if (!near.some(x => ['אחרונימ', 'האחרונימ', 'last', 'past', 'אחרונות', 'האחרונות'].includes(x))) continue;
    const to = addDays(today, -1);
    add(i, end, addDays(to, -(days - 1)), to, `${days} הימים האחרונים עד אתמול (${short(addDays(to, -(days - 1)))}–${short(to)})`, '', 'range');
  }

  // 3. תאריכים
  for (let i = 0; i < tk.length; i++) {
    if (!free(i)) continue;
    const { raw, n } = tk[i];
    const pre = (PREFIX.exec(n) ?? [''])[0];
    // ISO: 2026-11-03, ב־2026-11-03
    const iso = raw.replace(/^[ובמלה]{1,2}/, '');
    if (validIso(iso)) { add(i, i, iso, iso, dayLabel(iso), raw.slice(0, raw.length - iso.length)); continue; }
    // 21/11, 21.11.26 (באנגלית בלבד: 11/21)
    const dm = /^([ובמלה]{0,2})(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/.exec(raw);
    if (dm) {
      let [day, month] = [Number(dm[2]), Number(dm[3])];
      if ((latin && day <= 12) || month > 12) [day, month] = [month, day];
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        let d = null;
        if (dm[4]) d = `${dm[4].length === 2 ? 2000 + Number(dm[4]) : Number(dm[4])}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        else for (let k = 0; k <= 420; k++) { const x = addDays(limit, -k); if (Number(x.slice(5, 7)) === month && Number(x.slice(8, 10)) === day) { d = x; break; } }
        if (d && validIso(d)) { add(i, i, d, d, dayLabel(d), dm[1]); continue; }
      }
    }
    // היום / אתמול / שלשום / מחר (גם עם תחילית: מאתמול, עד היום)
    const rel = RELATIVE.has(n) ? [n, ''] : pre && RELATIVE.has(n.slice(1)) ? [n.slice(1), n[0]] : null;
    if (rel) { const off = RELATIVE.get(rel[0]); const d = addDays(today, off); add(i, i, d, d, `${RELATIVE_WORD[off]} (${short(d)})`, rel[1], 'relative'); continue; }
    // תחילת השנה / החודש / השבוע: "מתחילת השנה עד היום"
    if (/^[ומ]{0,2}תחילת$/.test(n) && tk[i + 1]) {
      const what = tk[i + 1].n;
      const sunday = addDays(today, -weekdayOf(today));
      const d = ['השנה', 'הזמנ', 'הרישומ'].includes(what) ? yearStart : what === 'החודש' ? hebrewMonth(today).days[0] : what === 'השבוע' ? sunday : null;
      if (d) { add(i, i + 1, d, d, `תחילת ${tk[i + 1].raw} (${short(d)})`, n.startsWith('מ') ? 'מ' : '', 'start'); i += 1; continue; }
    }
    // ראש חודש כסלו
    if (n.replace(PREFIX, '') === 'ראש' || n === 'ראש') {
      if (tk[i + 1]?.n === 'חודש' && tk[i + 2]) { const m = hebMonth(tk[i + 2].n); if (m) { const d = hebrewDayIso(1, m.key, limit); if (d) { add(i, i + 2, d, d, `ראש חודש ${hebrewParts(d).month} (${short(d)})`, n === 'ראש' ? '' : n.slice(0, n.length - 3)); i += 2; continue; } } }
    }
    // תאריך עברי: כ״א חשון · כא בחשון · 21 חשון · ה׳ אדר ב׳
    const day = dayOf(raw);
    const mon = day && tk[i + 1] && free(i + 1) ? hebMonth(tk[i + 1].n) : null;
    if (day && mon) {
      const len = mon.key === 'אדר' && /^[אב]$/.test(tk[i + 2]?.n ?? '') ? 2 : 1;
      const d = hebrewDayIso(day.day, mon.key, limit);
      if (d) { add(i, i + len, d, d, dayLabel(d), day.prefix); i += len; }
      continue;
    }
    // "מכ״א עד כ״ה חשון": החודש נכתב רק פעם אחת, בסוף
    const day2 = day && TO_WORDS.has(tk[i + 1]?.n ?? '') ? dayOf(tk[i + 2]?.raw ?? '') : null;
    const mon2 = day2 && tk[i + 3] ? hebMonth(tk[i + 3].n) : null;
    if (day && mon2) {
      const until = hebrewDayIso(day2.day, mon2.key, limit);
      const d = until && hebrewDayIso(day.day, mon2.key, until);
      if (d) add(i, i, d, d, dayLabel(d), day.prefix);
    }
  }

  // 4. ימי השבוע: "ביום שני", "יום ראשון שעבר", "on Monday", "מוצאי שבת" (תאריך מפורש לידם קובע)
  for (let i = 0; i < tk.length; i++) {
    if (!free(i)) continue;
    const w = tk[i].n;
    let wd = null, end = i, prefix = '';
    const yom = w === 'יומ' ? '' : /^[ובמל]{1,2}יומ$/.test(w) ? w.slice(0, -3) : null;
    if (yom != null && tk[i + 1]) { const d = DAY_NAMES.map(norm).indexOf(tk[i + 1].n); if (d >= 0) { wd = d; end = i + 1; prefix = yom; } }
    if (wd == null && EN_DAYS.includes(w)) wd = EN_DAYS.indexOf(w);
    if (wd == null && /^[ובמ]?מוצ(א)?ש$/.test(w)) { wd = 6; prefix = w.startsWith('ממ') || w.startsWith('ומ') || w.startsWith('במ') ? w[0] : ''; }
    if (wd == null && /^[ובמ]?מוצאי$/.test(w) && tk[i + 1]?.n === 'שבת') { wd = 6; end = i + 1; prefix = w.length > 5 ? w[0] : ''; }
    if (wd == null) continue;
    if (specs.some(s => s.kind === 'date' && Math.abs(s.i - i) <= 3)) { for (let k = i; k <= end; k++) used.add(k); continue; }
    const last = LAST_WORDS.has(tk[end + 1]?.n ?? '') || LAST_WORDS.has(tk[i - 1]?.n ?? '');
    let d = null;
    for (let k = last ? 7 : 0; k <= (last ? 13 : 6); k++) { const x = addDays(today, -k); if (weekdayOf(x) === wd) { d = x; break; } }
    add(i, end + (LAST_WORDS.has(tk[end + 1]?.n ?? '') ? 1 : 0), d, d, `יום ${DAY_NAMES[wd]} (${short(d)})`, prefix, 'weekday', `יום ${DAY_NAMES[wd]} ${short(d)}`);
  }

  // 5. חודשים בשמם: "בחודש תשרי", "בכסלו", "מתשרי עד כסלו", "Cheshvan", "November"
  for (let i = 0; i < tk.length; i++) {
    if (!free(i)) continue;
    const w = tk[i].n;
    const before = tk[i - 1]?.n ?? '';
    const monthWord = /^[ובמל]{0,2}חודש$/.test(before) || before === 'month' || before === 'of' && tk[i - 2]?.n === 'month';
    const m = hebMonth(w);
    if (m && (!RISKY.has(m.word) || monthWord || m.prefix)) {
      const r = hebrewMonthRange(m.key, today);
      if (r) add(monthWord && free(i - 1) ? i - 1 : i, i, r.from, r.to, `חודש ${r.name} (${short(r.from)}–${short(r.to)})`, monthWord ? before.replace(/חודש$/, '') : m.prefix, 'month');
      continue;
    }
    if (EN_MONTHS[w] && (w !== 'av' || monthWord)) {
      const r = hebrewMonthRange(EN_MONTHS[w], today);
      if (r) add(i, i, r.from, r.to, `חודש ${r.name} (${short(r.from)}–${short(r.to)})`, '', 'month');
      continue;
    }
    let g = GREG.indexOf(w);
    if (g < 0) { g = GREG_HE.indexOf(w); if (g < 0 && PREFIX.test(w)) g = GREG_HE.indexOf(w.replace(/^[ובמל]/, '')); }
    if (g >= 0 && (w !== 'may' || monthWord)) { const r = gregorianMonthRange(g, today); add(i, i, r.from, r.to, `${['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'][g]} (${short(r.from)}–${short(r.to)})`, '', 'month'); }
  }

  // 6. טווחים: "מ־X עד Y", "בין X ל־Y", "from X to Y"; "מאז X" / "since X" = עד היום
  specs.sort((a, b) => a.i - b.i);
  const out = [];
  for (let k = 0; k < specs.length; k++) {
    const a = specs[k], b = specs[k + 1];
    const prevA = tk[a.i - 1]?.n ?? '';
    const between = prevA === 'בינ' || prevA === 'between';
    const fromMark = a.prefix.includes('מ') || FROM_WORDS.has(prevA) || between || a.kind === 'start';
    if (b && b.i - a.j <= 3) {
      const gap = tk.slice(a.j + 1, b.i).map(x => x.n);
      const toMark = gap.some(x => TO_WORDS.has(x) && (x !== 'and' || between)) || ((fromMark || between) && (b.prefix.includes('ל') || b.prefix === 'ו'));
      if (toMark && (fromMark || gap.some(x => ['עד', 'ועד', 'until', 'till', 'through', 'thru'].includes(x)) || between)) {
        const to = b.to;
        out.push({ from: a.from, to, label: `מ־${a.name} עד ${b.name} (${short(a.from)}–${short(to)})` });
        k++;
        continue;
      }
    }
    if (fromMark && !between && a.from < today && a.kind !== 'month' && a.kind !== 'week') {
      out.push({ from: a.from, to: today, label: `מ־${a.name} עד היום (${short(a.from)}–${short(today)})` });
      continue;
    }
    out.push({ from: a.from, to: a.to, label: a.label });
  }
  const seen = new Set();
  return out.filter(p => { const key = `${p.from}|${p.to}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 3);
}

/**
 * התקופות שנשאלו: מההודעה הנוכחית, ואם אין בה, מההודעות הקודמות של התלמיד בשיחה (האחרונה קודם, עד שתיים).
 * @param {string} text
 * @param {string[]} previous  ההודעות הקודמות של התלמיד, מהישנה לחדשה
 * @returns {{ from: string, to: string, label: string, fromHistory?: boolean }[]}
 */
export function askedPeriods(text, previous, today, yearStart = null) {
  const now = periodsIn(text, today, yearStart);
  if (now.length) return now;
  for (const p of [...(previous ?? [])].reverse().slice(0, 2)) {
    const found = periodsIn(p, today, yearStart);
    if (found.length) return found.map(x => ({ ...x, fromHistory: true }));
  }
  return [];
}

export const _internals = { tokens, dayOf, skeleton, hebrewMonthRange };

const SEDRA_YEARS = new Map();
/** שם הפרשה של השבת הזו (בלי ניקוד), או null בשבת של חג */
export function parashaOf(shabbat) {
  try {
    const hd = new HDate(new Date(`${shabbat}T12:00:00Z`));
    const y = hd.getFullYear();
    if (!SEDRA_YEARS.has(y)) SEDRA_YEARS.set(y, getSedra(y, false));
    const r = SEDRA_YEARS.get(y).lookup(hd);
    return r.chag || !r.parsha?.length ? null : r.parsha.map(p => shownParasha(String(Locale.gettext(p, 'he')).replace(/־/g, ' ').replace(/[֑-ׇ]/g, '').trim())).join('-');
  } catch { return null; }
}
