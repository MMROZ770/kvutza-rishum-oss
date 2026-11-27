// רישום נוכחות מרשימת שמות בהודעה: משגיח (ובהרשאה גם רושם) שולח בסמס או בוואטסאפ את רשימת מי שנכח,
// למשל רושם שראה תלמידים רק אחרי שהחזיר את הטאבלט. המערכת רושמת את כולם כנוכחים ושולחת אישור עם השמות שנרשמו.
// בדרך כלל המערכת שואלת לפני שהיא כותבת; ברישום נוכחות היא כותבת קודם ומאשרת אחר כך, ואפשר לתקן בתשובה:
// "בלי X" (מחזיר את הרישום שלו למה שהיה), "גם Y" (מוסיף), "ביטול" (מחזיר את כל הרשימה), בתוך זמן סביר (הגדרה).
// השמות מזוהים ב־public/name-match.mjs (ראשי תיבות, קיצורים, כינויים, כתיב שונה). מה שלא זוהה בוודאות לא נרשם ומדווח.
// השולח מזוהה לפי מספר הטלפון שלו בטבלת המשתמשים, וההיקף, חלון הרישום (לרושם) וההרשאות זהים לרישום בטאבלט.
// אותו קוד משמש את העוזר הפנימי ואת Claude / ChatGPT (הנתיב POST /api/attendance/text), עם אותו פענוח ואותו נוסח אישור.
import { randomUUID, randomBytes } from 'node:crypto';
import { audit, getSetting, loadPrincipal, displayNames } from './store.mjs';
import { can, canAccessStudent, canMarkAt, registrationWindow, windowFor } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { requiredFor, validSignaturesSql } from './declaration-rule.mjs';
import { declarationThresholds } from './declarations.mjs';
import { slotsBetween, addDays, localDate } from './schedule.mjs';
import { intlPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { disabledFeatures } from './features.mjs';
import { parseNameList, _internals } from '../public/name-match.mjs';
import { hebrewDate, hebrewParts } from '../public/hebrew.mjs';

const { norm } = _internals;
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const errorCode = () => `E500-${Array.from(randomBytes(6), b => CODE_CHARS[b % CODE_CHARS.length]).join('')}`;
const hm = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

export const DEFAULT_TEXT_SETTINGS = Object.freeze({ correctMinutes: 120, requireKeyword: false, channels: Object.freeze({ sms: true, whatsapp: true }) });
export const SOURCE_LABEL = { sms: 'סמס', whatsapp: 'וואטסאפ', assistant: 'עוזר AI', connector: 'Claude / ChatGPT', app: 'הדבקת רשימה' };
const REASON_TEXT = { scope: 'לא בקבוצות שלך', window: 'חלון הרישום כבר נסגר', left: 'לא לומד בישיבה בתאריך הזה', unknown: 'לא נמצא' };

export async function textSettings(db) {
  const raw = await getSetting(db, 'attendance_text', null);
  const v = raw && typeof raw === 'object' ? raw : {};
  const minutes = Number(v.correctMinutes);
  return {
    correctMinutes: Number.isInteger(minutes) && minutes >= 5 && minutes <= 24 * 60 ? minutes : DEFAULT_TEXT_SETTINGS.correctMinutes,
    requireKeyword: v.requireKeyword === true,
    channels: { sms: v.channels?.sms !== false, whatsapp: v.channels?.whatsapp !== false },
  };
}

// ===== מה ההודעה מבקשת =====
const CANCEL_RE = /^\s*(ביטול|בטל|לבטל|תבטל|בטלו|לבטל את הרשימה|cancel|undo)\s*[.!]*\s*$/i;
const REMOVE_RE = /^\s*(בלי|חוץ מ|מלבד|להוריד|תוריד|הורד|תמחק|למחוק|מחק|הסר|להסיר|לא היה|לא היו|לא הגיע|לא הגיעו|without|remove)(?=[\s:\-–]|$)\s*[:\-–]?\s*([\s\S]+)$/i;
const ADD_RE = /^\s*(גם|תוסיף|הוסף|להוסיף|תוסיפו|ועוד|also|add)(?=[\s:\-–]|$)\s*[:\-–]?\s*([\s\S]+)$/i;

/**
 * round 11: a question to the bot, not a list (a list never asks): a question mark, or a question / request word at the start.
 * "מי לא נכח היום בחסידות בוקר?" names a day and a seder, and still goes to the bot. "נוכחים..." is always a list.
 */
export function asksQuestion(text) {
  const t = String(text ?? '').trim();
  if (/^(נוכחים|נוכחות|רשימת נוכחים)(\s|:|$)/.test(t)) return false;
  return /[?？؟]/.test(t) || /^(מי|מה|מהם|כמה|האם|איזה|איזו|אילו|מתי|למה|איך|תן|תני|אפשר|תבדוק|בדוק|תראה|הצג|תכין|שלח|תשלח|תוסיף הערה|who|what|how|when|is|are|can|show|send)(\s|$)/i.test(t);
}

/** list / add / remove / cancel, והטקסט שאחרי מילת הפעולה */
export function commandOf(text) {
  const t = String(text ?? '').trim();
  if (CANCEL_RE.test(t)) return { kind: 'cancel', body: '' };
  let m = REMOVE_RE.exec(t);
  if (m) return { kind: 'remove', body: m[2].trim() };
  m = ADD_RE.exec(t);
  if (m) return { kind: 'add', body: m[2].trim() };
  return { kind: 'list', body: t };
}

// ===== סדר ותאריך מתוך ההודעה =====
const TRIGGERS = new Set(['נוכחים', 'נוכחות', 'נכחו', 'היו', 'הגיעו', 'רשימת', 'רשימה', 'רשום', 'לרשום', 'תרשום', 'תרשמו', 'נא', 'בבקשה', 'נוכח', 'present', 'attendance', 'list'].map(norm));
const RELATIVE = new Map([['היום', 0], ['הבוקר', 0], ['הערב', 0], ['אתמול', -1], ['אמש', -1], ['שלשום', -2]].map(([w, n]) => [norm(w), n]));
const WEEKDAYS = new Map([['ראשון', 0], ['שני', 1], ['שלישי', 2], ['רביעי', 3], ['חמישי', 4], ['שישי', 5], ['שבת', 6]].map(([w, n]) => [norm(w), n]));
const LETTER_VAL = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ל': 30, 'מ': 40, 'נ': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'צ': 90, 'ק': 100, 'ר': 200, 'ש': 300, 'ת': 400 };
const monthKey = m => norm(m).replace(/[וי]/g, '').replace(/^מרחשנ$/, 'חשנ').replace(/^אדר[אב]$/, 'אדר');
const MONTHS = new Set(['תשרי', 'חשון', 'מרחשון', 'כסלו', 'טבת', 'שבט', 'אדר', 'ניסן', 'אייר', 'סיון', 'תמוז', 'אב', 'אלול'].map(monthKey));
const MARKED = /[\u05D0-\u05EA][״"'׳][\u05D0-\u05EA]/;

function dayNumber(raw) {
  const t = String(raw).replace(/["״׳'`]/g, '');
  if (/^\d{1,2}$/.test(t)) return Number(t);
  if (!/^[\u05D0-\u05EA]{1,3}$/.test(t)) return null;
  const v = [...norm(t)].reduce((n, c) => n + (LETTER_VAL[c] ?? 1000), 0);
  return v >= 1 && v <= 30 ? v : null;
}

/** התאריך האחרון (עד היום, עד שנה אחורה) שבו חל היום הזה בחודש העברי הזה */
function hebrewToIso(day, month, today) {
  const key = monthKey(month);
  for (let k = 0; k <= 400; k++) {
    const d = addDays(today, -k);
    const p = hebrewParts(d);
    if (p.day === day && monthKey(p.month) === key) return d;
  }
  return null;
}

/** הכינויים של כל סדר: השם המלא, הקיצור (רק כשנכתב עם גרשיים: ח״ב, כדי ש"נא" לא ייחשב נ״א), והמילה הראשונה (חסידות / נגלה) */
function sederAliases(sedarim) {
  const out = [];
  const firstWord = new Map();
  for (const s of sedarim) {
    const words = String(s.name).split(/\s+/).map(norm).filter(Boolean);
    if (words.length) out.push({ words, ids: [s.id] });
    const short = norm(s.short_name ?? '');
    if (short && short !== words.join('')) out.push({ words: [short], ids: [s.id], marked: true });
    if (words.length > 1) { if (!firstWord.has(words[0])) firstWord.set(words[0], []); firstWord.get(words[0]).push(s.id); }
  }
  for (const [w, ids] of firstWord) out.push({ words: [w], ids });
  return out.sort((a, b) => b.words.length - a.words.length);
}

/**
 * הכותרת של ההודעה: איזה סדר (אם נכתב), איזה תאריך (אם נכתב), והאם יש מילת פתיחה ("נוכחים").
 * מחזיר את הטקסט בלי החלקים האלה (rest), כדי שרק השמות יגיעו לזיהוי.
 */
export function readHeader(text, { sedarim, today }) {
  const src = String(text ?? '');
  const tokens = [...src.matchAll(/\S+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length, n: norm(m[0]) }));
  const consumed = new Set();
  const aliases = sederAliases(sedarim);
  let sederIds = null, sederConflict = false, date = null, dateBad = false;
  const eq = (tok, word, first) => tok.n === word || (first && tok.n.length > word.length && /^[בלהמו]/.test(tok.n) && tok.n.slice(1) === word);
  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    for (const a of aliases) {
      if (i + a.words.length > tokens.length) continue;
      if (!a.words.every((w, k) => !consumed.has(i + k) && eq(tokens[i + k], w, k === 0))) continue;
      if (a.marked && !MARKED.test(tokens[i].raw)) continue;
      for (let k = 0; k < a.words.length; k++) consumed.add(i + k);
      if (sederIds && !a.ids.some(id => sederIds.includes(id))) sederConflict = true;
      else sederIds = sederIds ? sederIds.filter(id => a.ids.includes(id)) : [...a.ids];
      break;
    }
  }
  const setDate = (d, idx) => { if (!d) return; if (date && date !== d) dateBad = true; date = d; for (const i of idx) consumed.add(i); };
  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    const t = tokens[i];
    if (RELATIVE.has(t.n)) { setDate(addDays(today, RELATIVE.get(t.n)), [i]); continue; }
    if (/^\d{4}-\d{2}-\d{2}$/.test(t.raw.replace(/[.,:]$/, '')) && validDate(t.raw.replace(/[.,:]$/, ''))) { setDate(t.raw.replace(/[.,:]$/, ''), [i]); continue; }
    const dm = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?[.,:]?$/.exec(t.raw);
    if (dm) {
      const day = Number(dm[1]), month = Number(dm[2]);
      for (let k = 0; k <= 400; k++) { const d = addDays(today, -k); if (Number(d.slice(8, 10)) === day && Number(d.slice(5, 7)) === month) { setDate(d, [i]); break; } }
      continue;
    }
    // "יום שני", "ביום שני", "מוצ"ש"
    if (['יומ', 'ביומ', 'מיומ', 'ליומ'].includes(t.n) && tokens[i + 1] && WEEKDAYS.has(tokens[i + 1].n)) {
      const wd = WEEKDAYS.get(tokens[i + 1].n);
      for (let k = 0; k <= 6; k++) { const d = addDays(today, -k); if (new Date(`${d}T12:00:00Z`).getUTCDay() === wd) { setDate(d, [i, i + 1]); break; } }
      continue;
    }
    if (['מוצש', 'במוצש', 'מוצאש'].includes(t.n) || (['מוצאי', 'במוצאי'].includes(t.n) && tokens[i + 1]?.n === 'שבת')) {
      for (let k = 0; k <= 6; k++) { const d = addDays(today, -k); if (new Date(`${d}T12:00:00Z`).getUTCDay() === 6) { setDate(d, t.n.startsWith('מוצא') || t.n === 'במוצאי' ? [i, i + 1] : [i]); break; } }
      continue;
    }
    // תאריך עברי: ח׳ כסלו · י"ב בכסלו · 8 כסלו
    const next = tokens[i + 1];
    if (next) {
      const mk = monthKey(next.n.replace(/^ב(?=.{2,})/, '')), mk2 = monthKey(next.n);
      const month = MONTHS.has(mk2) ? next.n : MONTHS.has(mk) ? next.n.replace(/^ב/, '') : null;
      const day = month ? dayNumber(t.raw) : null;
      if (month && day) { setDate(hebrewToIso(day, month, today), [i, i + 1]); i += 1; continue; }
    }
  }
  // מילות פתיחה בתחילת ההודעה ("נוכחים", "נא לרשום"), עד השם הראשון
  let trigger = false, leading = 0;
  for (const [i, t] of tokens.entries()) {
    if (consumed.has(i)) { leading += 1; continue; }
    if (TRIGGERS.has(t.n) || /^[:\-–.]+$/.test(t.raw)) { consumed.add(i); trigger = true; leading += 1; continue; }
    break;
  }
  let rest = '';
  let pos = 0;
  tokens.forEach((t, i) => { rest += src.slice(pos, t.start) + (consumed.has(i) ? ' '.repeat(t.raw.length) : t.raw); pos = t.end; });
  rest += src.slice(pos);
  return { sederIds, sederConflict, date, dateBad, trigger, headerFirst: leading > 0, rest: rest.replace(/^[\s:\-–.]+/, '').replace(/[ \t]+/g, ' ').trim() };
}

/** הסדר שההודעה מדברת עליו. בלי סדר בהודעה: הסדר שמתקיים עכשיו, או זה שהסתיים לאחרונה. */
export function pickSlot({ config, sederIds, date, now, today, nameOf }) {
  const day = date ?? today;
  if (day > today) return { error: 'אי אפשר לרשום נוכחות לתאריך עתידי.' };
  const dayText = day === today ? 'היום' : `ב${hebrewDate(day, { style: 'short' })}`;
  const slotsOn = d => slotsBetween(config, d, d).filter(s => !sederIds || sederIds.includes(s.sederId)).sort((a, b) => a.startsAt - b.startsAt);
  const usable = s => s.startsAt <= now;
  let slots = slotsOn(day);
  if (sederIds && !slots.length) {
    if (!date) {
      // סדר שעוד לא התחיל היום ("ח״ע" בבוקר): הכוונה כנראה לפעם האחרונה שהתקיים
      for (let k = 1; k <= 7 && !slots.length; k++) slots = slotsOn(addDays(today, -k));
      if (slots.length) return finish(slots.at(-1));
    }
    return { error: `${sederIds.length === 1 ? `הסדר ${nameOf(sederIds[0])}` : 'הסדר שנכתב'} לא מתקיים ${dayText}.` };
  }
  if (day === today) {
    const started = slots.filter(usable);
    if (!started.length) {
      if (date || sederIds) {
        if (!date && sederIds) { for (let k = 1; k <= 7; k++) { const s = slotsOn(addDays(today, -k)); if (s.length) return finish(s.at(-1)); } }
        return { error: `${sederIds?.length === 1 ? `הסדר ${nameOf(sederIds[0])}` : 'הסדר'} עוד לא התחיל היום.` };
      }
      for (let k = 1; k <= 3; k++) { const s = slotsOn(addDays(today, -k)); if (s.length) return finish(s.at(-1)); }
      return { error: 'אין סדר שהתקיים לאחרונה. כתוב את שם הסדר והתאריך.' };
    }
    const current = started.find(s => s.endsAt >= now);
    if (current) return finish(current);
    if (sederIds && started.length > 1 && sederIds.length > 1) return finish(started.sort((a, b) => b.endsAt - a.endsAt)[0]);
    return finish(started.sort((a, b) => b.endsAt - a.endsAt)[0]);
  }
  if (!slots.length) return { error: `לא התקיים סדר ${dayText}.` };
  if (slots.length > 1) return { error: `באיזה סדר? ${dayText} התקיימו ${slots.map(s => s.name).join(', ')}. כתוב את שם הסדר.` };
  return finish(slots[0]);

  function finish(slot) {
    if (slot.allCancelled) return { error: `הסדר ${slot.name} בוטל ב${hebrewDate(slot.date, { style: 'short' })}.` };
    return { slot };
  }
}

// ===== זיהוי השמות =====
const LATE_TAIL = /(?:^|[\s\-–(])\s*(?:ב?איחור|מאחר|איחר|late)\s*(?:של\s*)?(\d{1,3})?\s*(?:דקות|דק׳|דק'|דק|ד׳|min(?:utes)?)?\s*\)?\s*$/i;
const LATE_LINE = /^\s*(?:מאחרים|איחורים|באיחור|מאחר|late)\s*[:\-–]\s*/i;

const wordsOf = t => String(t ?? '').split(/\s+/).map(norm).filter(Boolean);
const coveredBy = (inner, outer) => { const o = new Set(wordsOf(outer)); const w = wordsOf(inner); return w.length > 0 && w.every(x => o.has(x) || o.has(x.replace(/^ו/, ''))); };

/**
 * השמות שבטקסט, מול התלמידים שבהיקף. כל קטע נבדק גם מול כל התלמידים: שם שמתאים יותר לתלמיד מחוץ להיקף
 * (למשל "פרידמן מנחם" כשבהיקף יש רק פרידמן יוסף יצחק) מדווח כ"לא בקבוצות שלך", ולא נרשם לתלמיד אחר.
 */
export function recognise(text, scoped, all) {
  const out = { matched: [], ambiguous: [], unknown: [], outside: [] };
  const seen = new Set();
  const inScope = new Set(scoped.map(s => String(s.id)));
  for (let line of String(text ?? '').split('\n')) {
    let lineLate = false;
    const lp = LATE_LINE.exec(line);
    if (lp) { lineLate = true; line = line.slice(lp[0].length); }
    for (let seg of line.split(/[,;،]/)) {
      let status = lineLate ? { status: 'late', minutes: null } : null;
      const m = LATE_TAIL.exec(seg);
      if (m && norm(seg.slice(0, m.index))) { status = { status: 'late', minutes: m[1] ? Number(m[1]) : null }; seg = seg.slice(0, m.index); }
      if (!norm(seg)) continue;
      const r = parseNameList(seg, scoped);
      if (all && all !== scoped) {
        const g = parseNameList(seg, all);
        for (const o of g.matched.filter(m => !inScope.has(m.studentId))) {
          const mine = [...r.matched.filter(m => coveredBy(m.token, o.token)).map(m => m.score), ...r.ambiguous.filter(a => coveredBy(a.token, o.token)).map(a => a.candidates[0]?.score ?? 0)];
          const lost = r.unknown.filter(u => coveredBy(u, o.token));
          if (!mine.length && !lost.length) continue;
          if (mine.some(s => s >= o.score)) continue;                 // בהיקף יש התאמה טובה לפחות באותה מידה
          r.matched = r.matched.filter(m => !coveredBy(m.token, o.token));
          r.ambiguous = r.ambiguous.filter(a => !coveredBy(a.token, o.token));
          r.unknown = r.unknown.filter(u => !coveredBy(u, o.token));
          if (!out.outside.some(x => x.studentId === o.studentId)) out.outside.push({ studentId: o.studentId, token: o.token });
        }
      }
      for (const x of r.matched) {
        if (seen.has(x.studentId)) continue;
        seen.add(x.studentId);
        out.matched.push({ ...x, status: status?.status ?? 'present', lateMinutes: status?.minutes ?? null });
      }
      out.ambiguous.push(...r.ambiguous);
      out.unknown.push(...r.unknown);
    }
  }
  // "לא בטוח מי": מי שכבר נרשם מאותה הודעה לא מוצע שוב (כנראה זה תלמיד אחר באותו שם)
  for (const a of out.ambiguous) { const rest = a.candidates.filter(c => !seen.has(c.studentId)); if (rest.length) a.candidates = rest; }
  return out;
}

const joinNames = list => list.join(', ');

/**
 * @param {{ db: any, cipher: any, transports?: any, whatsapp?: () => any, now?: () => Date, demo?: boolean, simulate?: { sms?: Function, whatsapp?: Function } | null }} deps
 */
export function attendanceText({ db, cipher, transports = {}, whatsapp = () => null, now = () => new Date(), demo = false, simulate = null }) {
  /** המשתמש לפי מספר הטלפון (הראשי או אחד הנוספים) */
  async function staffByPhone(phone) {
    const key = intlPhone(phone);
    if (!key) return null;
    const rows = (await db.query('SELECT id, phone, extra_phones FROM users WHERE is_active AND deleted_at IS NULL')).rows;
    const u = rows.find(r => intlPhone(r.phone) === key || (r.extra_phones ?? []).some(p => intlPhone(p) === key));
    return u ? loadPrincipal(db, u.id) : null;
  }
  /** היכולת פעילה: האדמין לא כיבה לכולם, והמשתמש לא כיבה לעצמו */
  async function enabledFor(me) {
    if ((await disabledFeatures(db)).includes('attendance_text')) return false;
    const v = (await db.query("SELECT value FROM user_prefs WHERE user_id = $1 AND key = 'features'", [me.id])).rows[0]?.value;
    return !(v && typeof v === 'object' && v.attendance_text === false);
  }

  /** התלמידים: כולם (שורה אחת לכל תלמיד), ואלה שבהיקף של המשתמש ולומדים בישיבה בתאריך */
  async function studentsFor(me, date) {
    const base = await cacheFor(db).base();
    const seen = new Set();
    const rows = base.rows.filter(s => !seen.has(s.id) && seen.add(s.id));
    const names = displayNames(rows);
    const present = s => s.status !== 'left' && !(s.exit_on && iso(s.exit_on) <= date) && !(s.enrolled_on && iso(s.enrolled_on) > date);
    const shape = s => ({ id: s.id, name: names.get(s.id), last_name: s.last_name, first_name: s.first_name, first_name_full: s.first_name_full, nickname: s.nickname,
      first_name_en: s.first_name_en, last_name_en: s.last_name_en, father_name: s.father_name });
    // round 22: a test group's students are never matched from a list of names (src/test-groups.mjs)
    const all = rows.filter(s => present(s) && (!s.group_is_test || me?.reviewer));
    const scoped = all.filter(s => canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.classIds }));
    return { base, byId: new Map(rows.map(s => [s.id, s])), names, all: all.map(shape), scoped: scoped.map(shape) };
  }

  /** הרשימה האחרונה של המשתמש שעדיין אפשר לתקן, והמצב שלה אחרי התיקונים (מי נרשם בה ועדיין לא הוסר) */
  async function lastList(me, at, minutes) {
    const row = (await db.query(`SELECT * FROM attendance_texts WHERE user_id = $1 AND parent_id IS NULL AND kind = 'list' AND status = 'done' AND created_at > $2
      ORDER BY id DESC LIMIT 1`, [me.id, new Date(at.getTime() - minutes * 60_000)])).rows[0];
    return row ?? null;
  }
  async function familyState(parent) {
    const rows = (await db.query("SELECT kind, marked, removed FROM attendance_texts WHERE (id = $1 OR parent_id = $1) AND status = 'done' ORDER BY id", [parent.id])).rows;
    const state = new Map();
    for (const r of rows) {
      for (const m of r.marked ?? []) if (!state.has(m.studentId)) state.set(m.studentId, m);
      for (const x of r.removed ?? []) state.delete(x.studentId);
    }
    return state;
  }
  /** בקשה פתוחה מהבוט שנשלחה לאיש הצוות אחרי הרשימה: "ביטול" שלו שייך לבוט */
  async function botRequestAfter(userId, since) {
    try {
      return (await db.query("SELECT 1 FROM bot_requests WHERE status = 'open' AND expires_at > now() AND $1 = ANY(recipients) AND created_at > $2 LIMIT 1", [userId, since])).rows.length > 0;
    } catch { return false; }
  }
  async function openBotCodes(userId) {
    try { return new Set((await db.query("SELECT code FROM bot_requests WHERE status = 'open' AND expires_at > now() AND $1 = ANY(recipients)", [userId])).rows.map(r => r.code)); }
    catch { return new Set(); }
  }

  /** כתיבת הרישומים (באותה עסקה עם שורת ההודעה). onlyIf: רק אם הרישום הנוכחי הוא עדיין זה שהרשימה כתבה. */
  async function writeMarks(q, entries, { me, slot, source, textId, at }) {
    const out = [];
    for (const e of entries) {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${e.studentId}|${slot.sederId}|${slot.date}`]);
      const cur = (await q.query('SELECT status, late_minutes, event_id FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [e.studentId, slot.sederId, slot.date])).rows[0] ?? null;
      if (e.onlyIf && String(cur?.event_id ?? '') !== String(e.onlyIf)) { out.push({ ...e, skipped: 'changed' }); continue; }
      const id = randomUUID();
      const status = e.status;
      const late = status === 'late' && Number.isInteger(e.lateMinutes) && e.lateMinutes >= 0 && e.lateMinutes <= 600 ? e.lateMinutes : null;
      await q.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome, outcome_reason, late_minutes, source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'applied',$8,$9,$10)`, [id, e.studentId, slot.sederId, slot.date, status, at, me.id, `text:${textId}`, late, source]);
      await q.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at, event_id = EXCLUDED.event_id, late_minutes = EXCLUDED.late_minutes`,
        [e.studentId, slot.sederId, slot.date, status === 'clear' ? 'cleared' : status, at, id, late]);
      out.push({ studentId: e.studentId, status, lateMinutes: late, before: cur && cur.status !== 'cleared' ? { status: cur.status, lateMinutes: cur.late_minutes } : null, eventId: id });
    }
    return out;
  }

  /**
   * הלב: פענוח ההודעה, בדיקות, כתיבה (אלא אם dryRun) ונוסח האישור.
   * inbound: הודעה נכנסת. אז מחזירים null כשההודעה לא נראית כמו רשימת נוכחות (והבוט עונה עליה כרגיל).
   * studentIds: רשימה מוכנה (אחרי תצוגה מקדימה שהמשתמש אישר), בלי פענוח שמות.
   */
  async function handle({ me, text, channel, phone = null, dryRun = false, sederId = null, date = null, studentIds = null, inbound = false, at = now() }) {
    const settings = await textSettings(db);
    const raw = String(text ?? '').slice(0, 4000);
    const cmd = studentIds ? { kind: 'list', body: '' } : commandOf(raw);
    const today = localDate(at);
    const base = await cacheFor(db).base();
    const sedarim = base.config.sedarim.filter(x => x.is_active && !x.is_one_time);
    const sederName = id => sedarim.find(x => x.id === id)?.name ?? base.config.sedarim.find(x => x.id === id)?.name ?? id;

    // ----- תיקון של הרשימה האחרונה -----
    let parent = null;
    if (cmd.kind !== 'list') {
      parent = await lastList(me, at, settings.correctMinutes);
      if (!parent) {
        if (inbound && cmd.kind !== 'add') return null;                     // "ביטול" בלי רשימה אחרונה: לא שלנו (אולי תשובה לבוט)
        if (cmd.kind === 'add') cmd.kind = 'list';                          // "גם X" בלי רשימה: רשימה חדשה
        else return { ok: false, error: `אין רשימה מהשעות האחרונות לתקן (תיקון אפשרי עד ${settings.correctMinutes} דקות אחרי השליחה).` };
      } else if (inbound && cmd.kind === 'cancel' && await botRequestAfter(me.id, parent.created_at)) return null;
    }

    // ----- הסדר והתאריך -----
    let slot, header = null;
    if (parent) {
      slot = slotsBetween(base.config, iso(parent.on_date), iso(parent.on_date)).find(s => s.sederId === parent.seder_id)
        ?? { sederId: parent.seder_id, date: iso(parent.on_date), name: sederName(parent.seder_id), startsAt: at, endsAt: at };
    } else {
      header = readHeader(cmd.body, { sedarim, today });
      if (sederId && !sedarim.some(x => x.id === sederId)) return { ok: false, error: 'סדר לא תקין.' };
      if (date && !validDate(date)) return { ok: false, error: 'תאריך לא תקין.' };
      const ids = sederId ? [sederId] : header.sederIds;
      if (!sederId && header.sederConflict) return { ok: false, error: 'בהודעה כתובים שני סדרים שונים. שלח רשימה לכל סדר בנפרד.', explicit: true };
      if (!date && header.dateBad) return { ok: false, error: 'בהודעה כתובים שני תאריכים שונים.', explicit: true };
      const picked = pickSlot({ config: base.config, sederIds: ids, date: date ?? header.date, now: at, today, nameOf: sederName });
      if (picked.error) {
        if (inbound && !header.trigger && !header.sederIds && !header.date) return null;
        return { ok: false, error: picked.error, explicit: true };
      }
      slot = picked.slot;
    }

    // ----- השמות -----
    const people = await studentsFor(me, slot.date);
    const nameOf = id => people.names.get(id) ?? id;
    // מי שלא רואה פרטי תלמידים (רושם): תלמיד מחוץ לקבוצות שלו לא מזוהה בכלל. בלי זה שם חלקי, או מזהה שנשלח ישירות,
    // היו מחזירים את השם המלא של תלמיד מקבוצה אחרת.
    const blind = !can(me, 'students.view_full');
    let found;
    if (studentIds) {
      // מזהים, או { studentId, status: present|late, lateMinutes } (רשימה שאושרה אחרי תצוגה מקדימה)
      const inScope = new Set(people.scoped.map(s => s.id));
      const list = new Map();
      for (const x of Array.isArray(studentIds) ? studentIds.slice(0, 1000) : []) {
        const e = x && typeof x === 'object' ? { id: String(x.studentId ?? x.id ?? ''), status: x.status === 'late' ? 'late' : 'present', lateMinutes: Number.isInteger(x.lateMinutes) ? x.lateMinutes : null }
          : { id: String(x ?? ''), status: 'present', lateMinutes: null };
        if (e.id && !list.has(e.id)) list.set(e.id, e);
      }
      found = { matched: [...list.values()].filter(e => inScope.has(e.id)).map(e => ({ studentId: e.id, token: nameOf(e.id), score: 1, status: e.status, lateMinutes: e.lateMinutes })), ambiguous: [], unknown: [],
        outside: blind ? [] : [...list.values()].filter(e => !inScope.has(e.id)).map(e => ({ studentId: e.id, token: nameOf(e.id) })) };
    } else {
      const namesText = parent ? cmd.body : header.rest;
      // הזיהוי עצמו תמיד מול כל התלמידים (אחרת שם של תלמיד מקבוצה אחרת היה נרשם בטעות לתלמיד דומה מהקבוצה שלו).
      // לרושם, שם שזוהה מחוץ לקבוצות שלו חוזר כמו שם שלא נמצא: רק מה שהוא הקליד, בלי השם המלא ובלי המזהה.
      found = recognise(namesText, people.scoped, people.all);
      if (blind && found.outside.length) { found.unknown.push(...found.outside.map(o => o.token)); found.outside = []; }
    }

    if (inbound && cmd.kind === 'list') {
      // הודעה שלא נפתחת ב"נוכחים" או בשם הסדר: נחשבת לרשימה רק אם רובה שמות (ולפחות שניים), בלי סימן שאלה
      const explicit = header.trigger || (header.headerFirst && (header.sederIds || header.date));
      const recognised = found.matched.length + found.ambiguous.length + found.outside.length;
      const total = recognised + found.unknown.length;
      if (!explicit) {
        if (settings.requireKeyword || /[?？]/.test(raw) || found.matched.length < 2 || recognised / Math.max(1, total) < 0.7) return null;
      } else if (!recognised && !found.unknown.length) return null;
    }

    // "גם אני רוצה לשאול..." או "בלי קשר, ..." אחרי רשימה: אם אין בהם אף שם, ההודעה לא שלנו (הבוט עונה)
    if (inbound && cmd.kind !== 'list' && cmd.kind !== 'cancel' && !found.matched.length && !found.ambiguous.length && !found.outside.length) return null;

    if (cmd.kind === 'remove') return removeFrom({ me, parent, found, raw, channel, phone, dryRun, slot, nameOf, at });
    if (cmd.kind === 'cancel') return cancelList({ me, parent, raw, channel, phone, dryRun, slot, nameOf, at });

    // ----- רשימה או הוספה: מי נרשם, מי כבר היה רשום, ומי לא -----
    const refused = found.outside.map(x => ({ studentId: x.studentId, reason: 'scope' }));
    const groupOf = new Map([...people.byId.values()].map(s => [s.id, s.group_id]));
    const windowSetting = base.settings.get('registration_window') ?? { mode: 'after_end', minutes: 10 };
    const windowRules = base.settings.get('registration_window_rules') ?? [];
    let closesAt = null;
    const candidates = [];
    for (const m of found.matched) {
      const win = registrationWindow(slot, windowFor(windowRules, windowSetting, slot.sederId, groupOf.get(m.studentId) ?? null));
      if (!canMarkAt(me, at, win)) { refused.push({ studentId: m.studentId, reason: 'window' }); closesAt = closesAt && closesAt > win.closes ? closesAt : win.closes; continue; }
      candidates.push(m);
    }
    const current = candidates.length ? new Map((await db.query('SELECT student_id, status, late_minutes FROM attendance_marks WHERE seder_id = $1 AND on_date = $2 AND student_id = ANY($3)',
      [slot.sederId, slot.date, candidates.map(c => c.studentId)])).rows.map(r => [r.student_id, r])) : new Map();
    const already = candidates.filter(c => ['present', 'late'].includes(current.get(c.studentId)?.status));
    const toWrite = candidates.filter(c => !['present', 'late'].includes(current.get(c.studentId)?.status));
    const kind = parent ? 'add' : 'list';

    let id = null, written = toWrite.map(c => ({ studentId: c.studentId, status: c.status, lateMinutes: c.lateMinutes, before: null }));
    const source = ['sms', 'whatsapp', 'assistant', 'connector'].includes(channel) ? channel : 'app';
    if (!dryRun) {
      const res = await db.tx(async q => {
        const row = (await q.query(`INSERT INTO attendance_texts (parent_id, channel, phone, user_id, body_enc, kind, seder_id, on_date, unknown, ambiguous, refused, created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [parent?.id ?? null, channel, intlPhone(phone) ?? null, me.id, cipher.encrypt(raw || '(רשימה מוכנה)'), kind, slot.sederId, slot.date,
          JSON.stringify(found.unknown), JSON.stringify(found.ambiguous.map(a => ({ token: a.token, candidates: a.candidates.map(c => c.studentId) }))), JSON.stringify(refused), at])).rows[0];
        const marks = await writeMarks(q, toWrite, { me, slot, source, textId: row.id, at });
        await q.query('UPDATE attendance_texts SET marked = $2 WHERE id = $1', [row.id, JSON.stringify(marks)]);
        await audit(q, { userId: me.id, action: 'attendance.text', entity: 'attendance_text', entityId: String(row.id),
          after: { channel, kind, sederId: slot.sederId, date: slot.date, marked: marks.length, already: already.length, unknown: found.unknown.length, ambiguous: found.ambiguous.length, refused: refused.length } });
        return { id: Number(row.id), marks };
      });
      id = res.id; written = res.marks;
      cacheFor(db).noteWrite();
    }
    const result = {
      ok: true, id, kind, dryRun, channel, blind,
      seder: { id: slot.sederId, name: slot.name ?? sederName(slot.sederId) }, date: slot.date, dateHebrew: hebrewDate(slot.date, { style: 'short' }),
      marked: written.map(w => ({ studentId: w.studentId, name: nameOf(w.studentId), status: w.status, lateMinutes: w.lateMinutes ?? null })),
      already: already.map(c => ({ studentId: c.studentId, name: nameOf(c.studentId) })),
      ambiguous: found.ambiguous.map(a => ({ token: a.token, candidates: a.candidates.map(c => ({ studentId: c.studentId, name: nameOf(c.studentId), score: c.score })) })),
      unknown: found.unknown,
      refused: refused.map(r => ({ ...r, name: nameOf(r.studentId), reasonText: REASON_TEXT[r.reason] ?? r.reason })),
      closesAt: closesAt ? hm(closesAt) : null,
      declaration: !dryRun && me.role === 'registrar' && written.length ? await declarationNote(me, slot, written.map(w => groupOf.get(w.studentId))) : null,
    };
    result.reply = replyText(result, { today, correctMinutes: settings.correctMinutes });
    if (id) await db.query('UPDATE attendance_texts SET reply = $2 WHERE id = $1', [id, result.reply]);
    return result;
  }

  /**
   * רושם שרשם בסדר שנדרשת בו הצהרה: תזכורת בסוף האישור, כל עוד הקבוצה לא נספרת.
   * round 23 (src/declaration-rule.mjs): a group counts once a signature holds for it (his own, or another registrar's who marked in
   * that group of the seder) or it was approved afterwards; an approval counts as a signature here too.
   */
  async function declarationNote(me, slot, groupIds) {
    const base = await cacheFor(db).base();
    const setting = base.settings.get('declaration') ?? null;
    const groups = [...new Set(groupIds.filter(Boolean))].filter(g => requiredFor(setting, base.declOverride, slot.date, g));
    if (!groups.length) return null;
    const covered = new Set((await db.query(`SELECT v.g FROM (${validSignaturesSql(c => `${c} = $1`, '$3')}) v WHERE v.seder_id = $2
      UNION SELECT group_id FROM declaration_waivers WHERE on_date = $1 AND seder_id = $2`, [slot.date, slot.sederId, JSON.stringify(base.declThresholds ?? await declarationThresholds(db))])).rows.map(r => r.g));
    return covered.has('*') || groups.every(g => covered.has(g)) ? null : 'בסדר הזה נדרשת הצהרת רושם: בלי חתימה על "סיימתי לרשום" במסך הרישום הסדר לא ייספר.';
  }

  /** "בלי X": מחזיר את הרישום של X למה שהיה לפני הרשימה (רק אם לא השתנה מאז) */
  async function removeFrom({ me, parent, found, raw, channel, phone, dryRun, slot, nameOf, at }) {
    const state = await familyState(parent);
    const hits = [], notInList = [];
    // שם שזוהה כמה תלמידים, ורק אחד מהם ברשימה: זה הוא
    for (const m of found.matched) { if (state.has(m.studentId)) hits.push(m.studentId); else notInList.push(nameOf(m.studentId)); }
    for (const a of found.ambiguous) {
      const inList = a.candidates.filter(c => state.has(c.studentId));
      if (inList.length === 1) hits.push(inList[0].studentId); else notInList.push(a.token);
    }
    notInList.push(...found.unknown, ...found.outside.map(o => o.token));
    const entries = [...new Set(hits)].map(sid => { const m = state.get(sid); return { studentId: sid, status: m.before?.status ?? 'clear', lateMinutes: m.before?.lateMinutes ?? null, onlyIf: m.eventId }; });
    let removed = entries.map(e => ({ studentId: e.studentId, restored: e.status }));
    let id = null, changed = [];
    if (!dryRun && entries.length) {
      const res = await db.tx(async q => {
        const row = (await q.query(`INSERT INTO attendance_texts (parent_id, channel, phone, user_id, body_enc, kind, seder_id, on_date, unknown, created_at) VALUES ($1,$2,$3,$4,$5,'remove',$6,$7,$8,$9) RETURNING id`,
          [parent.id, channel, intlPhone(phone) ?? null, me.id, cipher.encrypt(raw), slot.sederId, slot.date, JSON.stringify(notInList), at])).rows[0];
        const marks = await writeMarks(q, entries, { me, slot, source: ['sms', 'whatsapp', 'assistant', 'connector'].includes(channel) ? channel : 'app', textId: row.id, at });
        const done = marks.filter(m => !m.skipped).map(m => ({ studentId: m.studentId, restored: m.status }));
        await q.query('UPDATE attendance_texts SET removed = $2 WHERE id = $1', [row.id, JSON.stringify(done)]);
        await audit(q, { userId: me.id, action: 'attendance.text', entity: 'attendance_text', entityId: String(row.id), after: { channel, kind: 'remove', parent: Number(parent.id), removed: done.length } });
        return { id: Number(row.id), done, changed: marks.filter(m => m.skipped).map(m => m.studentId) };
      });
      id = res.id; removed = res.done; changed = res.changed;
      cacheFor(db).noteWrite();
    }
    const result = { ok: true, id, kind: 'remove', dryRun, channel, seder: { id: slot.sederId, name: slot.name }, date: slot.date, dateHebrew: hebrewDate(slot.date, { style: 'short' }),
      removed: removed.map(r => ({ studentId: r.studentId, name: nameOf(r.studentId), restored: r.restored })), changed: changed.map(sid => ({ studentId: sid, name: nameOf(sid) })),
      notInList };
    result.reply = replyText(result, { today: localDate(at) });
    if (id) await db.query('UPDATE attendance_texts SET reply = $2 WHERE id = $1', [id, result.reply]);
    return result;
  }

  /** "ביטול": כל הרישומים של הרשימה (והתוספות שלה) חוזרים למה שהיה */
  async function cancelList({ me, parent, raw, channel, phone, dryRun, slot, nameOf, at }) {
    const state = await familyState(parent);
    const entries = [...state.values()].map(m => ({ studentId: m.studentId, status: m.before?.status ?? 'clear', lateMinutes: m.before?.lateMinutes ?? null, onlyIf: m.eventId }));
    let id = null, done = entries.map(e => ({ studentId: e.studentId, restored: e.status })), changed = [];
    if (!dryRun) {
      const res = await db.tx(async q => {
        const row = (await q.query(`INSERT INTO attendance_texts (parent_id, channel, phone, user_id, body_enc, kind, seder_id, on_date, created_at) VALUES ($1,$2,$3,$4,$5,'cancel',$6,$7,$8) RETURNING id`,
          [parent.id, channel, intlPhone(phone) ?? null, me.id, cipher.encrypt(raw), slot.sederId, slot.date, at])).rows[0];
        const marks = await writeMarks(q, entries, { me, slot, source: ['sms', 'whatsapp', 'assistant', 'connector'].includes(channel) ? channel : 'app', textId: row.id, at });
        const ok = marks.filter(m => !m.skipped).map(m => ({ studentId: m.studentId, restored: m.status }));
        await q.query('UPDATE attendance_texts SET removed = $2 WHERE id = $1', [row.id, JSON.stringify(ok)]);
        await q.query("UPDATE attendance_texts SET status = 'cancelled' WHERE id = $1", [parent.id]);
        await audit(q, { userId: me.id, action: 'attendance.text', entity: 'attendance_text', entityId: String(row.id), after: { channel, kind: 'cancel', parent: Number(parent.id), restored: ok.length } });
        return { id: Number(row.id), ok, changed: marks.filter(m => m.skipped).map(m => m.studentId) };
      });
      id = res.id; done = res.ok; changed = res.changed;
      cacheFor(db).noteWrite();
    }
    const result = { ok: true, id, kind: 'cancel', dryRun, channel, seder: { id: slot.sederId, name: slot.name }, date: slot.date, dateHebrew: hebrewDate(slot.date, { style: 'short' }),
      removed: done.map(r => ({ studentId: r.studentId, name: nameOf(r.studentId), restored: r.restored })), changed: changed.map(sid => ({ studentId: sid, name: nameOf(sid) })) };
    result.reply = replyText(result, { today: localDate(at) });
    if (id) await db.query('UPDATE attendance_texts SET reply = $2 WHERE id = $1', [id, result.reply]);
    return result;
  }

  /** שליחת האישור בערוץ שבו הגיעה ההודעה */
  async function deliver(channel, phone, text) {
    const to = intlPhone(phone);
    if (!to || !text) return 'skipped';
    if (channel === 'sms') { if (!transports.sms) return 'skipped'; await transports.sms(to, text); return 'sent'; }
    if (channel === 'whatsapp') {
      const client = whatsapp?.();
      if (!client) return 'skipped';
      const r = await client.sendText(to, text);          // ההודעה נכנסה עכשיו, ולכן חלון 24 השעות פתוח
      await db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, status) VALUES ($1,'out',$2,'text',$3,'sent')", [r?.id ?? null, to, cipher.encrypt(text)]);
      return 'sent';
    }
    return 'skipped';
  }

  /**
   * הודעה נכנסת (סמס מאיבנט או וואטסאפ). מחזיר true אם היא טופלה כאן (רשימת נוכחות או תיקון), ואז הבוט לא עונה עליה.
   * כל הודעה אחרת (שאלה לבוט, תשובה בקוד לבקשה) עוברת לבוט כמו קודם.
   */
  async function inbound({ channel, phone, text, at = now(), smsRowId = null }) {
    if (!String(text ?? '').trim()) return false;
    if (asksQuestion(text)) return false;          // round 11: a question goes to the bot, even when it names a day or a seder
    let me = null;
    try {
      const settings = await textSettings(db);
      if (settings.channels[channel] === false) return false;
      me = await staffByPhone(phone);
      if (!me || !can(me, 'attendance.sms') || !can(me, 'attendance.mark') || !(await enabledFor(me))) return false;
      const codes = await openBotCodes(me.id);
      if ([...String(text).matchAll(/(?<!\d)(\d{3})(?!\d)/g)].some(m => codes.has(m[1]))) return false;   // תשובה בקוד לבקשה מהבוט
    } catch (error) {
      console.error('attendance text check', error.message);
      return false;
    }
    let result;
    try {
      result = await handle({ me, text, channel, phone, inbound: true, at });
      if (!result) return false;
    } catch (error) {
      console.error('attendance text failed', error.message);
      const code = errorCode();
      await recordFault(db, { kind: 'attendance', severity: 'error', summary: `רשימת נוכחות ב${SOURCE_LABEL[channel] ?? channel} לא נרשמה בגלל תקלה (${code}).`, details: { code, error: String(error.message).slice(0, 200) }, userId: me.id });
      result = { ok: false, reply: `הרשימה לא נרשמה בגלל תקלה (קוד שגיאה ${code}). אפשר לנסות שוב, או לרשום במסך הרישום.` };
    }
    const reply = result.ok === false && !result.reply ? `${result.error} לא נרשם דבר.` : result.reply;
    let delivery = 'skipped';
    try { delivery = await deliver(channel, phone, reply); }
    catch (error) {
      delivery = 'failed';
      recordFault(db, { kind: 'attendance', severity: 'warn', summary: `האישור על רשימת הנוכחות לא נשלח ב${SOURCE_LABEL[channel] ?? channel}.`, details: { error: String(error.message).slice(0, 200), text: result.id ?? null }, userId: me.id }).catch(() => {});
    }
    if (channel === 'sms' && smsRowId) {
      await db.query('UPDATE sms_incoming SET draft_enc = $2, draft_state = $3, draft_at = now(), draft_meta = $4 WHERE id = $1',
        [smsRowId, cipher.encrypt(reply), delivery === 'sent' ? 'sent' : 'ready', JSON.stringify({ who: 'staff', attendanceText: result.id ?? null, auto: delivery === 'sent' })]).catch(() => {});
    }
    return true;
  }

  const routes = {
    /**
     * רשימת נוכחות מטקסט, בשם המשתמש המחובר (העוזר, Claude / ChatGPT, או הדבקה במסך). אותו פענוח ואותו נוסח אישור כמו בסמס.
     * dryRun: רק מה היה נרשם. studentIds: רשימה מוכנה (אחרי תצוגה מקדימה). sederId / date: במקום מה שכתוב בטקסט.
     */
    'POST /api/attendance/text': async ({ me, body }) => {
      need(me, 'attendance.mark');
      const channel = me.mcp ? 'connector' : body.channel === 'assistant' ? 'assistant' : 'app';
      const text = String(body.text ?? '');
      if (!text.trim() && !Array.isArray(body.studentIds)) throw fail(400, 'הרשימה ריקה');
      const r = await handle({ me, text, channel, dryRun: body.dryRun === true, sederId: body.sederId || null, date: body.date || null, studentIds: Array.isArray(body.studentIds) ? body.studentIds : null });
      if (!r.ok) throw fail(400, r.error);
      return r;
    },

    /** היומן: רשימות שנשלחו בהודעה (למסך הרושמים). מי שאין לו הרשאת "הצהרת הרושם" רואה רק את שלו. */
    'GET /api/attendance/texts': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const all = can(me, 'declaration.manage');
      if (!all && !can(me, 'attendance.sms') && !can(me, 'attendance.mark')) throw fail(403, 'אין הרשאה');
      const p = url.searchParams;
      const to = validDate(p.get('to')) ? p.get('to') : localDate(now());
      const from = validDate(p.get('from')) ? p.get('from') : addDays(to, -30);
      const args = [from, to];
      let where = 'COALESCE(t.on_date, t.created_at::date) BETWEEN $1 AND $2';
      if (!all) { args.push(me.id); where += ` AND t.user_id = $${args.length}`; }
      const rows = (await db.query(`SELECT t.*, u.display_name AS user_name, s.name AS seder_name FROM attendance_texts t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN sedarim s ON s.id = t.seder_id
        WHERE ${where} ORDER BY t.id DESC LIMIT 300`, args)).rows;
      const base = await cacheFor(db).base();
      const seen = new Set();
      const names = displayNames(base.rows.filter(s => !seen.has(s.id) && seen.add(s.id)));
      const nm = id => names.get(id) ?? id;
      return {
        from, to, canSimulate: !!simulate && can(me, 'settings.manage'), canManage: can(me, 'settings.manage'),
        texts: rows.map(r => ({ id: Number(r.id), parentId: r.parent_id == null ? null : Number(r.parent_id), at: r.created_at, channel: r.channel, channelLabel: SOURCE_LABEL[r.channel] ?? r.channel,
          user: r.user_name, kind: r.kind, status: r.status, sederId: r.seder_id, seder: r.seder_name, date: iso(r.on_date), dateHebrew: r.on_date ? hebrewDate(iso(r.on_date), { style: 'short' }) : null,
          text: cipher.decrypt(r.body_enc) ?? '', reply: r.reply ?? '',
          marked: (r.marked ?? []).map(m => ({ studentId: m.studentId, name: nm(m.studentId), status: m.status, lateMinutes: m.lateMinutes ?? null })),
          removed: (r.removed ?? []).map(m => ({ studentId: m.studentId, name: nm(m.studentId), restored: m.restored })),
          unknown: r.unknown ?? [], ambiguous: (r.ambiguous ?? []).map(a => ({ token: a.token, candidates: (a.candidates ?? []).map(nm) })),
          refused: (r.refused ?? []).map(x => ({ studentId: x.studentId, name: nm(x.studentId), reasonText: REASON_TEXT[x.reason] ?? x.reason })) })),
      };
    },

    'GET /api/attendance/text/settings': async ({ me }) => {
      need(me, 'settings.manage');
      return { ...(await textSettings(db)), defaults: DEFAULT_TEXT_SETTINGS };
    },
    'POST /api/attendance/text/settings': async ({ me, body }) => {
      need(me, 'settings.manage');
      const prev = await textSettings(db);
      const minutes = body.correctMinutes == null ? prev.correctMinutes : Number(body.correctMinutes);
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 24 * 60) throw fail(400, 'זמן התיקון: בין 5 דקות ל־24 שעות');
      const next = { correctMinutes: minutes, requireKeyword: body.requireKeyword == null ? prev.requireKeyword : body.requireKeyword === true,
        channels: { sms: body.channels?.sms == null ? prev.channels.sms : body.channels.sms !== false, whatsapp: body.channels?.whatsapp == null ? prev.channels.whatsapp : body.channels.whatsapp !== false } };
      await db.tx(async q => {
        await q.query("INSERT INTO settings (key, value) VALUES ('attendance_text', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(next)]);
        await audit(q, { userId: me.id, action: 'settings.attendance_text', entity: 'settings', after: next });
      });
      return { ok: true, ...next };
    },

    /** בהדגמה בלבד: הודעה נכנסת מדומה (סמס או וואטסאפ) ממספר כלשהו. עוברת בדיוק את המסלול של הודעה אמיתית: רשימת נוכחות, ואם לא, הבוט. */
    'POST /api/inbound/simulate': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!simulate) throw fail(404, 'לא נמצא');
      const phone = intlPhone(body.phone);
      const text = String(body.text ?? '').trim().slice(0, 1500);
      if (!phone) throw fail(400, 'מספר לא תקין');
      if (!text) throw fail(400, 'ההודעה ריקה');
      const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'sms';
      const fn = simulate[channel];
      if (!fn) throw fail(503, channel === 'whatsapp' ? 'וואטסאפ לא מחובר בהדגמה' : 'סמס לא זמין');
      const before = Number((await db.query('SELECT COALESCE(max(id), 0) AS m FROM attendance_texts')).rows[0].m);
      await fn({ phone, text });
      // ממתינים עד שתי שניות לתשובה, כדי להציג אותה מיד
      for (let i = 0; i < 20; i++) {
        const row = (await db.query('SELECT reply, id FROM attendance_texts WHERE phone = $1 AND id > $2 ORDER BY id DESC LIMIT 1', [phone, before])).rows[0];
        if (row?.reply) return { ok: true, via: 'attendance', reply: row.reply, id: Number(row.id) };   // (not "handled": the server reads that as a streamed answer)
        await new Promise(r => setTimeout(r, 100));
      }
      return { ok: true, via: 'bot', reply: null };
    },
  };

  return { routes, inbound, handle, staffByPhone };
}

// ===== נוסח האישור =====
/** נוסח קצר וברור לסמס: מה נרשם, מה כבר היה, מה לא זוהה, ואיך מתקנים */
export function replyText(r, { today, correctMinutes = 120 } = {}) {
  const when = r.date === today ? 'היום' : `ב${hebrewDate(r.date, { style: 'short' })}`;
  const where = `${r.seder?.name ?? ''} ${when}`.trim();
  const lines = [];
  if (r.kind === 'cancel') {
    lines.push(r.removed.length ? `הרשימה של ${where} בוטלה. ${r.removed.length} רישומים חזרו למה שהיה.` : `אין מה לבטל ברשימה של ${where}.`);
    if (r.changed?.length) lines.push(`לא שוחזרו, כי הרישום שלהם השתנה מאז: ${joinNames(r.changed.map(x => x.name))}.`);
    return lines.join('\n');
  }
  if (r.kind === 'remove') {
    if (r.removed.length) lines.push(`הוסרו מהרשימה של ${where}: ${joinNames(r.removed.map(x => x.name))}. הרישום שלהם חזר למה שהיה.`);
    if (r.changed?.length) lines.push(`לא שוחזרו, כי הרישום שלהם השתנה מאז: ${joinNames(r.changed.map(x => x.name))}.`);
    if (r.notInList?.length) lines.push(`לא ברשימה: ${joinNames(r.notInList)}.`);
    if (!lines.length) lines.push('לא נמצא מה להסיר.');
    return lines.join('\n');
  }
  const verb = r.dryRun ? 'יירשמו' : r.kind === 'add' ? 'נוספו' : 'נרשמו';
  const present = r.marked.filter(m => m.status !== 'late');
  const late = r.marked.filter(m => m.status === 'late');
  const parts = [];
  if (present.length) parts.push(joinNames(present.map(m => m.name)));
  if (late.length) parts.push(`באיחור: ${joinNames(late.map(m => `${m.name}${m.lateMinutes != null ? ` (${m.lateMinutes} דק׳)` : ''}`))}`);
  if (r.marked.length) lines.push(`${verb} ${r.kind === 'add' ? `לרשימה של ${where}` : `כנוכחים ב${where}`} (${r.marked.length}): ${parts.join('. ')}.`);
  else if (r.already?.length) lines.push(`${r.dryRun ? 'אין את מי לרשום: ' : ''}כבר היו רשומים כנוכחים ב${where}: ${joinNames(r.already.map(x => x.name))}.`);
  else lines.push(r.dryRun ? `אין את מי לרשום ב${where}.` : `לא נרשם אף אחד ב${where}.`);
  if (r.marked.length && r.already?.length) lines.push(`כבר היו רשומים: ${joinNames(r.already.map(x => x.name))}.`);
  if (r.ambiguous?.length) lines.push(`לא בטוח מי: ${r.ambiguous.map(a => `"${a.token}"${a.candidates.length ? ` (${a.candidates.slice(0, 3).map(c => c.name).join(' / ')})` : ''}`).join('; ')}.`);
  // רושם: אותו נוסח לשם שלא קיים ולשם של תלמיד מקבוצה אחרת, כדי שהתשובה לא תגלה מי לומד בקבוצות האחרות
  if (r.unknown?.length) lines.push(`${r.blind ? 'לא נמצאו בקבוצות שלך' : 'לא זוהו'}: ${joinNames(r.unknown.map(t => `"${t}"`))}.`);
  const scope = r.refused?.filter(x => x.reason === 'scope') ?? [];
  const closed = r.refused?.filter(x => x.reason === 'window') ?? [];
  if (scope.length) lines.push(`לא נרשמו, כי אינם בקבוצות שלך: ${joinNames(scope.map(x => x.name))}.`);
  if (closed.length) lines.push(`לא נרשמו, כי חלון הרישום נסגר${r.closesAt ? ` ב־${r.closesAt}` : ''}: ${joinNames(closed.map(x => x.name))}. אפשר לבקש מהמשגיח.`);
  if (r.declaration) lines.push(r.declaration);
  if (!r.dryRun && (r.marked.length || r.ambiguous?.length || r.unknown?.length)) lines.push(`לתיקון (עד ${correctMinutes >= 120 && correctMinutes % 60 === 0 ? `${correctMinutes / 60} שעות` : `${correctMinutes} דקות`}): "בלי" ושם, "גם" ושם, או "ביטול".`);
  return lines.join('\n');
}
