// קבלת תלמידים, חלק E: מועמד אחד מהרבה רשומות. התאמת טפסים (שאלון, המלצה) ורשומות מהמשרד לאותו מועמד, כפילויות, מיזוג ופיצול,
// רשימת הממליצים, הזמנות להמלצה לפי ישיבה, וייבוא של גיליון טפסים שמולאו.
//
// שני כללים שהכל נשען עליהם:
//   1. אחים וחברים אינם אותו אדם. שם פרטי שונה + תאריך לידה שונה = אנשים שונים, גם כשכל פרטי ההורים זהים. תאומים (אותו תאריך, שם אחר):
//      הצעה לבדיקה לכל היותר. שני מועמדים לעולם לא מתמזגים לבד: מיזוג הוא תמיד החלטה של מנהל.
//   2. כל שיוך אוטומטי מוסבר והפיך: לכל שיוך נשמרים הציון והסיבות (adm_suggestions, status 'confirmed', decided_by 'auto'),
//      כל החלטה של מנהל נרשמת בהיסטוריה של התיק, שיוך שגוי מנתקים, ומיזוג שגוי מבטלים (applicant.merged שומר מה הועבר).
//
// הציון (score, פונקציה טהורה): קודם נקבעת "קבוצה" לפי כללים (אותו אדם / כנראה / אולי / כנראה לא / אנשים שונים), ורק בתוך הקבוצה
// הציון עולה עם מספר הפרטים התואמים. כך שום צירוף של פרטי משפחה (טלפון של אב, מייל של אם, שם משפחה, עיר) לא יכול להגיע לשיוך אוטומטי.
// הטבלה המלאה: r12-adm-match.md.
import { newId, sha256 } from './security.mjs';
import { fail, needAdm, admCan, admSettings, applicantOut, loadApplicant, columnOf, logEvent, createApplicant, applyIdent, recompute, admAudit } from './adm-core.mjs';
import { formById, formByKind, createSubmission, storeAnswers } from './adm-submissions.mjs';
import { inputItems, validEmail } from '../public/adm-form-core.mjs';
import { applicantName } from '../public/adm-shared.mjs';
import { intlPhone, formatPhone } from './phones.mjs';
import { _internals as NM, matchName } from '../public/name-match.mjs';
import { readXlsx, readCsv, toTable } from './xlsx-read.mjs';
import { importDeps, googleAccess, demoGoogle } from './student-import.mjs';

// =====================================================================================================================
// חלק א: השוואה טהורה (בלי מסד). score(a, b), decide(list, settings), yeshivaRel(a, b)
// =====================================================================================================================

const INVISIBLE = /[­​-‏‪-‮⁠-⁩﻿]/g;       // סימני כיוון ורווחים בלתי נראים (מופיעים בשמות ובמיילים שהודבקו)
const NIQQUD = /[֑-ֽֿ-ׇ]/g;                                      // ניקוד וטעמים, בלי המקף העברי (05BE)
/** טקסט נקי להשוואה: בלי סימנים בלתי נראים ובלי ניקוד, רווח אחד בין מילים */
export const cleanText = v => String(v ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(NIQQUD, '').replace(/\s+/g, ' ').trim();
const round3 = n => Math.round(n * 1000) / 1000;
/** מרחק עריכה (החלפה, השמטה, הוספה, והיפוך של שני תווים סמוכים), עד max; מעבר לזה מחזיר max + 1 */
function editDistance(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < low) low = v;
    }
    if (low > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return Math.min(prev[b.length], max + 1);
}
const isoDate = v => (v == null || v === '' ? null : v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : (/^\d{4}-\d{2}-\d{2}/.exec(String(v))?.[0] ?? null));

// ----- שמות -----
const KNOWN_ABBR = { ממ: 'מנחם מענדל', ייצ: 'יוסף יצחק', יוצ: 'יוסף יצחק', שז: 'שניאור זלמן', שנז: 'שניאור זלמן', שדב: 'שלום דובער', לויצ: 'לוי יצחק', דב: 'דובער' };
const QUOTES = '"\'`׳״‘’“”';
const ABBR_GERSHAYIM = new RegExp(`^[א-ת]{1,3}[${QUOTES}][א-ת]$`);                  // מ"מ · יי"צ · שנ"ז
const ABBR_DOTS = new RegExp(`^[א-ת]([.${QUOTES}][א-ת])+[.${QUOTES}]?$`);            // מ.מ · י.י.
const ABBR_ONE = new RegExp(`^[א-ת][.${QUOTES}]$`);                                  // מ. · מ'
const NO_NICK = new Set(['אין', 'ללא', 'לא', 'כנל', 'none', 'no']);
const HONORIFICS = new Set(['הרב', 'רב', 'ר', 'הרר', 'מר', 'גב', 'הת', 'התמים', 'שיחי', 'שי', 'שליטא', 'שתחי', 'תחי', 'נרו', 'ני', 'זל', 'עה', 'הכהן', 'הלוי', 'כהן', 'לוי', 'בן', 'בר', 'בת', 'mr', 'mrs', 'rabbi']);

/** מילות שם מנורמלות: { n, latin, init (ראשי תיבות שלא נפתחו), abbr (נפתח מקיצור מוכר) } */
function nameTokens(text) {
  const s = cleanText(String(text ?? '').replace(/־/g, ' ')).toLowerCase();
  if (!s) return [];
  const out = [];
  for (const tok of s.replace(/[()[\]{},;:!?/\\|]/g, ' ').replace(/[-–—_]/g, ' ').split(' ').filter(Boolean)) {
    const n = NM.norm(tok);
    if (!n) continue;
    const marked = ABBR_GERSHAYIM.test(tok) || ABBR_DOTS.test(tok) || ABBR_ONE.test(tok);
    if (KNOWN_ABBR[n] && (marked || n.length >= 3)) { for (const w of KNOWN_ABBR[n].split(' ')) out.push({ n: NM.norm(w), latin: false, abbr: true }); continue; }
    out.push({ n, latin: /^[a-z]+$/.test(n), init: marked && n.length <= 4 });
  }
  return out;
}
const squash = n => n.replace(/וו/g, 'ו').replace(/יי/g, 'י');
const SKEL = new Map();
function skel(t) {
  let s = SKEL.get(t.n);
  if (s === undefined) { s = NM.skeleton(t.latin ? t.n.replace(/(.)\1+/g, '$1') : t.n); if (SKEL.size > 50_000) SKEL.clear(); SKEL.set(t.n, s); }
  return s;
}
const REL = new Map();
/** היחס בין שתי מילים של שם: equal · spelling (כתיב מלא / חסר, יידיש מול עברית) · translit (אנגלית מול עברית) · nickname · typo · none */
function wordRel(x, y) {
  if (x.n === y.n) return 'equal';
  const key = x.n < y.n ? `${x.n}|${y.n}` : `${y.n}|${x.n}`;
  let r = REL.get(key);
  if (r !== undefined) return r;
  const cross = x.latin !== y.latin;
  const sx = skel(x), sy = skel(y);
  if (!cross && squash(x.n) === squash(y.n)) r = 'spelling';
  else if (sx.length >= 2 && sx === sy) r = cross ? 'translit' : 'spelling';
  else if (NM.sameGroup(x.n, y.n)) r = cross ? 'translit' : 'nickname';
  else {
    r = 'none';
    if (!cross) {
      const len = Math.min(x.n.length, y.n.length);
      const d = editDistance(x.n, y.n, 2);
      if ((d === 1 && len >= 3) || (d === 2 && len >= 7)) r = 'typo';
    }
    if (r === 'none' && sx.length >= 3 && sy.length >= 3 && editDistance(sx, sy, 1) <= 1) r = 'typo';
  }
  if (REL.size > 200_000) REL.clear();
  REL.set(key, r);
  return r;
}

/** התאמת מילים בין שני שמות, בלי תלות בסדר: קודם זהות, אחר כך ראשי תיבות, כתיב, תעתיק, כינוי, ולבסוף שגיאת הקלדה */
function align(A, B, { nick = true } = {}) {
  const freeA = A.map(() => true), freeB = B.map(() => true);
  const rels = [];
  let abbr = false;
  const take = (i, j, rel) => { freeA[i] = false; freeB[j] = false; rels.push(rel); if (A[i].abbr || B[j].abbr) abbr = true; };
  const pass = wanted => A.forEach((x, i) => {
    if (!freeA[i]) return;
    for (let j = 0; j < B.length; j++) {
      if (!freeB[j] || ((x.init || B[j].init) && x.n !== B[j].n)) continue;
      if (wordRel(x, B[j]) === wanted) { take(i, j, wanted); return; }
    }
  });
  pass('equal');
  // ראשי תיבות: כל אות היא האות הראשונה של מילה פנויה בצד השני, לפי הסדר (ש"ב = שלום בער)
  const initials = (X, Y, freeX, freeY) => X.forEach((x, i) => {
    if (!freeX[i] || !x.init) return;
    const letters = [...x.n];
    const open = Y.map((_, j) => j).filter(j => freeY[j] && !Y[j].init);
    for (let s = 0; s + letters.length <= open.length; s++) {
      if (!letters.every((ch, k) => Y[open[s + k]].n[0] === ch)) continue;
      freeX[i] = false;
      for (let k = 0; k < letters.length; k++) freeY[open[s + k]] = false;
      rels.push('initials');
      return;
    }
  });
  initials(A, B, freeA, freeB);
  initials(B, A, freeB, freeA);
  pass('spelling'); pass('translit'); if (nick) pass('nickname'); pass('typo');
  return { rels, abbr, restA: freeA.filter(Boolean).length, restB: freeB.filter(Boolean).length };
}
const RANK = { none: 0, differs: 1, typo: 2, soft: 3, variant: 4, equal: 5 };
/** דרגת ההתאמה של שם (פרטי או משפחה): equal · variant (כתיב) · soft (חסר שם שני, כינוי, ראשי תיבות, תעתיק) · typo · differs · none */
function gradeNames(A, B, { nick = true, partial = 'middle' } = {}) {
  if (!A.length || !B.length) return { grade: 'none', code: 'none' };
  const al = align(A, B, { nick });
  if (!al.rels.length || (al.restA && al.restB)) return { grade: 'differs', code: 'differs' };
  const has = r => al.rels.includes(r);
  if (has('typo')) return { grade: 'typo', code: 'typo' };
  if (al.restA || al.restB) return { grade: 'soft', code: has('nickname') ? 'nickname' : has('initials') || al.abbr ? 'initials' : partial };
  if (has('initials') || al.abbr) return { grade: 'soft', code: 'initials' };
  if (has('nickname')) return { grade: 'soft', code: 'nickname' };
  if (has('translit')) return { grade: 'soft', code: 'translit' };
  if (has('spelling')) return { grade: 'variant', code: 'spelling' };
  return { grade: 'equal', code: 'equal' };
}
const better = (x, y) => (!x || RANK[y.grade] > RANK[x.grade] ? y : x);
function bestOf(listA, listB, options) {
  let best = null;
  for (const a of listA) for (const b of listB) if (a.length && b.length) best = better(best, gradeNames(a, b, options));
  return best ?? { grade: 'none', code: 'none' };
}
function parentRel(A, B) {
  if (!A.length || !B.length) return null;
  const g = gradeNames(A, B).grade;
  return g === 'differs' ? 'differs' : g === 'equal' || g === 'variant' ? 'equal' : 'close';
}

// ----- תאריך לידה -----
const hamming = (x, y) => (x.length !== y.length ? 99 : [...x].filter((c, i) => c !== y[i]).length);
const swappedPair = (x, y) => { if (x.length !== y.length) return false; const d = [...x].map((c, i) => (c !== y[i] ? i : -1)).filter(i => i >= 0); return d.length === 2 && d[1] === d[0] + 1 && x[d[0]] === y[d[1]] && x[d[1]] === y[d[0]]; };
function birthRel(x, y) {
  if (!x || !y) return null;
  if (x === y) return { kind: 'equal', code: 'equal' };
  const [y1, m1, d1] = x.split('-'), [y2, m2, d2] = y.split('-');
  if (Math.abs(Date.UTC(+y1, +m1 - 1, +d1) - Date.UTC(+y2, +m2 - 1, +d2)) === 86_400_000) return { kind: 'close', code: 'day' };
  if (y1 === y2 && m1 === d2 && d1 === m2) return { kind: 'close', code: 'swap' };
  if (m1 === m2 && d1 === d2 && (Math.abs(+y1 - +y2) === 1 || hamming(y1, y2) === 1 || swappedPair(y1, y2))) return { kind: 'close', code: 'year' };
  const s1 = y1 + m1 + d1, s2 = y2 + m2 + d2;
  if (hamming(s1, s2) === 1 || swappedPair(s1, s2)) return { kind: 'close', code: 'digit' };
  return { kind: 'differs', code: 'differs' };
}

// ----- טלפון ומייל -----
/** המספר בלי קידומת המדינה ובלי אפס מוביל: 0581234501 = +972581234501 = 972-58-123-4501 = 581234501 */
export function phoneKey(v) {
  let d = cleanText(v).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('972') && d.length >= 11) d = d.slice(3);
  else if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  d = d.replace(/^0+/, '');
  return d.length >= 7 ? d : null;
}
function phoneRel(x, y) {
  if (x === y || (x.length >= 9 && y.length >= 9 && x.slice(-9) === y.slice(-9))) return { kind: 'equal' };
  if (Math.min(x.length, y.length) < 8 || editDistance(x, y, 1) !== 1) return null;
  if (x.length !== y.length) return { kind: 'close', code: 'missing' };
  return { kind: 'close', code: hamming(x, y) === 2 ? 'swap' : 'digit' };
}
/** כתובת מייל להשוואה: בלי סימנים בלתי נראים ורווחים, אותיות קטנות; ב־Gmail נקודות בשם ו"‎+תוספת" אינן חלק מהכתובת */
export function emailKey(v) {
  const s = cleanText(v).replace(/\s+/g, '').toLowerCase().replace(/^[<"']+|[>"',;.]+$/g, '');
  const at = s.lastIndexOf('@');
  if (at < 1 || at === s.length - 1) return null;
  let local = s.slice(0, at), domain = s.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '').replace(/\+.*$/, '');
  return local ? `${local}@${domain}` : null;
}
function emailRel(x, y) {
  if (x === y) return { kind: 'equal' };
  const ax = x.lastIndexOf('@'), ay = y.lastIndexOf('@');
  const lx = x.slice(0, ax), ly = y.slice(0, ay), dx = x.slice(ax + 1), dy = y.slice(ay + 1);
  const plain = s => s.replace(/\./g, '');
  if (plain(lx) === plain(ly) && dx !== dy && editDistance(dx, dy, 2) <= 2) return { kind: 'close', code: 'domain' };          // gmail.con · gmial.com · gamil.com
  if (Math.min(lx.length, ly.length) < 5 || editDistance(x, y, 2) > 2) return null;
  if (x.replace(/\d/g, '') === y.replace(/\d/g, '')) return null;                    // cohen1 / cohen2: שתי כתובות אמיתיות, לא שגיאת הקלדה
  return { kind: 'close', code: 'typo' };
}
function contactList(x, kind) {
  const keyOf = kind === 'phone' ? phoneKey : emailKey;
  const map = new Map();
  const add = (raw, role) => {
    if (raw == null || raw === '') return;
    const key = keyOf(raw);
    if (!key) return;
    const hit = map.get(key);
    if (hit) hit.roles.add(role); else map.set(key, { key, raw: String(raw), roles: new Set([role]) });
  };
  if (kind === 'phone') { add(x.phone, 'own'); add(x.fatherPhone, 'father'); add(x.motherPhone, 'mother'); for (const p of x.phones ?? []) add(p, 'other'); }
  else { add(x.email, 'own'); add(x.fatherEmail, 'father'); add(x.motherEmail, 'mother'); for (const e of x.emails ?? []) add(e, 'other'); }
  return [...map.values()];
}
const isParental = c => c.roles.has('father') || c.roles.has('mother');
/**
 * פרטי קשר משותפים. own: אותו מספר / כתובת של התלמיד עצמו בשני הצדדים, ואינו רשום בשום צד גם כפרט של הורה (פרט ששייך לאדם).
 * family: כל שיתוף אחר (של הורה, או "של התלמיד" שהוא בעצם של הורה): אחים חולקים אותו, ולכן אינו מזהה אדם.
 */
function compareContacts(LA, LB, rel) {
  const out = { own: null, ownClose: null, family: [], familyClose: [] };
  for (const a of LA) {
    for (const b of LB) {
      const r = rel(a.key, b.key);
      if (!r) continue;
      const person = a.roles.has('own') && b.roles.has('own') && !isParental(a) && !isParental(b);
      if (r.kind === 'equal') { if (person) out.own = { a, b }; else out.family.push({ a, b }); }
      else if (person) out.ownClose ??= { a, b, code: r.code };
      else out.familyClose.push({ a, b, code: r.code });
    }
  }
  return out;
}
const whose = c => (c.roles.has('father') && c.roles.has('mother') ? 'parents' : c.roles.has('father') ? 'father' : c.roles.has('mother') ? 'mother' : c.roles.has('own') ? 'own' : 'other');

// ----- ישיבה ועיר -----
const Y_ALIASES = [
  [new RegExp(`כפר\\s+חב[${QUOTES}]?ד|כפ[${QUOTES}]ח`, 'g'), 'כפח'], [new RegExp(`ק[${QUOTES}]ג`, 'g'), 'קרית גת'], [new RegExp(`ב[${QUOTES}]ש`, 'g'), 'בית שמש'],
  [new RegExp(`ת[${QUOTES}]א`, 'g'), 'תל אביב'], [new RegExp(`רא?של[${QUOTES}]צ`, 'g'), 'ראשון לציון'], [new RegExp(`מגדה[${QUOTES}]ע`, 'g'), 'מגדל העמק'], [new RegExp(`ק[${QUOTES}]א`, 'g'), 'קרית אתא'],
];
const Y_NOISE = new Set(['ישיבת', 'ישיבה', 'הישיבה', 'בישיבת', 'בישיבה', 'גדולה', 'הגדולה', 'ישיג', 'תותל', 'תות', 'תומכי', 'תמימים', 'חבד', 'ליובאוויטש', 'ליובאוויץ', 'ליובאויטש', 'לובביץ', 'ליובאוויטץ',
  'מתיבתא', 'ומתיבתא', 'שעי', 'עיהק', 'תו', 'שנה', 'שנים', 'בשנים', 'בשנת', 'שיעור', 'ואחר', 'כך', 'עד', 'yeshiva', 'yeshivas', 'yeshivah', 'gedola', 'chabad', 'lubavitch', 'tomchei', 'tmimim', 'of', 'the'].map(w => NM.norm(w)));
const Y_GENERIC = new Set(['קרית', 'קריית', 'כפר', 'בית', 'מגדל', 'תל', 'אור', 'ראשון', 'מכון', 'המכון', 'נוה', 'נווה', 'רמת', 'גבעת', 'הר', 'עיר', 'kiryat', 'kfar', 'beit', 'migdal', 'tel', 'machon'].map(w => NM.norm(w)));
const Y_CACHE = new Map();
function yeshivaTokens(text) {
  const raw = cleanText(String(text ?? '').replace(/־/g, ' ')).toLowerCase();
  if (!raw) return [];
  let hit = Y_CACHE.get(raw);
  if (hit) return hit;
  let s = raw;
  for (const [re, to] of Y_ALIASES) s = s.replace(re, to);
  hit = [];
  for (const tok of s.replace(/[()[\]{},;:!?/\\|.]/g, ' ').replace(/[-–—_]/g, ' ').split(' ').filter(Boolean)) {
    const n = NM.norm(tok);
    if (!n || n.length < 2 || /^\d+$/.test(n) || Y_NOISE.has(n)) continue;
    if (/^ה?תש[א-ת]{1,3}$/.test(n) && (n.length <= 5 || new RegExp(`[${QUOTES}]`).test(tok))) continue;       // שנה עברית: תשפ"ו
    hit.push({ n, s: NM.skeleton(/^[a-z]+$/.test(n) ? n.replace(/(.)\1+/g, '$1') : n), generic: Y_GENERIC.has(n) });
  }
  if (Y_CACHE.size > 20_000) Y_CACHE.clear();
  Y_CACHE.set(raw, hit);
  return hit;
}
const PREFIX = 'בוהלמ';
const sameToken = (x, y) => x.s === y.s || x.n === y.n
  || (x.n.length >= 4 && PREFIX.includes(x.n[0]) && x.n.slice(1) === y.n) || (y.n.length >= 4 && PREFIX.includes(y.n[0]) && y.n.slice(1) === x.n);
/**
 * האם שני שמות של ישיבה (טקסט חופשי) הם אותה ישיבה: 'equal' · 'close' · 'differs' · null (אחד מהם ריק).
 * מתעלם ממילים כמו ישיבת / תות"ל / חב"ד / גדולה ומשנים, ומשווה לפי שם המקום. "צפת" = "ישיבת תות״ל צפת" = "צפת תשפ״ה, קרית גת תשפ״ו".
 */
export function yeshivaRel(a, b) {
  const A = yeshivaTokens(a), B = yeshivaTokens(b);
  if (!A.length || !B.length) return null;
  const [S, L] = A.length <= B.length ? [A, B] : [B, A];
  for (let i = 0; i + S.length <= L.length; i++) {
    if (S.every((t, k) => sameToken(t, L[i + k])) && (S.length >= 2 || !S[0].generic)) return 'equal';
  }
  const shared = S.filter(t => !t.generic && L.some(u => sameToken(t, u))).length;
  if (shared && shared * 2 >= S.length) return 'close';
  if (S.length === 1 && L.length === 1 && S[0].s.length >= 3 && editDistance(S[0].s, L[0].s, 1) <= 1) return 'close';
  return 'differs';
}
/** מפתח גס של שם ישיבה, לקיבוץ ראשוני (שמות שנכתבו שונה מקבלים אותו מפתח כשזה אפשרי) */
export const yeshivaKey = text => yeshivaTokens(text).map(t => t.s).join(' ');
const cityKey = text => nameTokens(text).map(t => skel(t)).join(' ');

// ----- הכנת רשומה להשוואה (פעם אחת לכל אובייקט) -----
const PREP = new WeakMap();
const isLatinText = v => /^[\sa-z.'-]+$/i.test(String(v ?? '').trim()) && /[a-z]/i.test(String(v ?? ''));
function prep(x) {
  if (!x || typeof x !== 'object') return prep({});
  let p = PREP.get(x);
  if (p) return p;
  const last = nameTokens(x.lastName), lastEn = nameTokens(x.lastNameEn);
  const lastSet = new Set([...last, ...lastEn].map(t => t.n));
  const parent = v => nameTokens(v).filter(t => !HONORIFICS.has(t.n) && !lastSet.has(t.n));
  p = {
    first: nameTokens(x.firstName), firstEn: nameTokens(x.firstNameEn), last, lastEn,
    nick: nameTokens(x.nickname).filter(t => !NO_NICK.has(t.n)),
    father: parent(x.fatherName), mother: parent(x.motherName),
    birth: isoDate(x.birthDate), phones: contactList(x, 'phone'), emails: contactList(x, 'email'),
    yeshiva: x.yeshiva ?? x.recYeshiva ?? '', yeshivaId: x.yeshivaId ?? null, city: cityKey(x.city),
    show: { firstName: [x.firstName, x.firstNameEn].filter(Boolean).join(' / '), lastName: [x.lastName, x.lastNameEn].filter(Boolean).join(' / '), nickname: x.nickname ?? '',
      birthDate: isoDate(x.birthDate) ?? '', fatherName: x.fatherName ?? '', motherName: x.motherName ?? '', yeshiva: x.yeshiva ?? x.recYeshiva ?? '', city: x.city ?? '' },
  };
  p.hasContacts = p.phones.length + p.emails.length > 0;
  PREP.set(x, p);
  return p;
}

// ----- המשפטים בעברית -----
const WHO = { own: 'של התלמיד', father: 'של האב', mother: 'של האם', parents: 'של ההורים', other: 'שבתיק' };
const TEXT = {
  'birthDate.equal': 'תאריך לידה זהה', 'birthDate.day': 'תאריך הלידה שונה ביום אחד (אולי נולד אחרי השקיעה)', 'birthDate.swap': 'בתאריך הלידה היום והחודש הוחלפו',
  'birthDate.year': 'תאריך הלידה זהה חוץ מהשנה (אולי שגיאת הקלדה)', 'birthDate.digit': 'תאריך הלידה שונה בספרה אחת', 'birthDate.differs': 'תאריך לידה שונה',
  'firstName.equal': 'שם פרטי זהה', 'firstName.spelling': 'אותו שם פרטי בכתיב אחר', 'firstName.middle': 'אותו שם פרטי, בצד אחד חסר שם שני', 'firstName.nickname': 'כינוי של אותו שם פרטי',
  'firstName.nickfield': 'הכינוי בצד אחד הוא השם הפרטי בצד השני', 'firstName.initials': 'ראשי תיבות של אותו שם פרטי', 'firstName.translit': 'אותו שם פרטי באנגלית ובעברית',
  'firstName.swapped': 'השם הפרטי ושם המשפחה הוחלפו בין השדות', 'firstName.order': 'אותן מילים בשם, בחלוקה אחרת בין שם פרטי למשפחה', 'firstName.typo': 'שם פרטי שונה באות אחת (אולי שגיאת הקלדה, אולי אח)', 'firstName.differs': 'שם פרטי שונה',
  'lastName.equal': 'שם משפחה זהה', 'lastName.spelling': 'אותו שם משפחה בכתיב אחר', 'lastName.part': 'שם משפחה כפול: בצד אחד כתוב רק חלק ממנו', 'lastName.translit': 'אותו שם משפחה באנגלית ובעברית',
  'lastName.swapped': 'השם הפרטי ושם המשפחה הוחלפו בין השדות', 'lastName.order': 'אותן מילים בשם, בחלוקה אחרת בין שם פרטי למשפחה', 'lastName.typo': 'שם משפחה שונה באות אחת', 'lastName.differs': 'שם משפחה שונה',
  'fatherName.equal': 'שם האב זהה', 'fatherName.close': 'שם האב דומה', 'fatherName.differs': 'שם האב שונה', 'motherName.equal': 'שם האם זהה', 'motherName.close': 'שם האם דומה', 'motherName.differs': 'שם האם שונה',
  'yeshiva.equal': 'אותה ישיבה', 'yeshiva.close': 'כנראה אותה ישיבה', 'yeshiva.differs': 'ישיבה אחרת', 'city.equal': 'אותה עיר',
  'phone.equal': 'אותו טלפון של התלמיד', 'phone.digit': 'הטלפון של התלמיד שונה בספרה אחת', 'phone.swap': 'בטלפון של התלמיד שתי ספרות סמוכות הוחלפו', 'phone.missing': 'בטלפון של התלמיד חסרה או נוספה ספרה',
  'email.equal': 'אותו מייל של התלמיד', 'email.domain': 'אותו מייל של התלמיד, עם שגיאה בסיומת (למשל gmial במקום gmail)', 'email.typo': 'המייל של התלמיד שונה באות או שתיים',
};
function familyText(kind, pair, close) {
  const noun = kind === 'phone' ? 'טלפון' : 'מייל';
  const wa = whose(pair.a), wb = whose(pair.b);
  const tail = kind === 'phone' ? '(אחים חולקים טלפון של הורה)' : '(אחים חולקים מייל של הורה)';
  if (close) return `ה${noun} ${WHO[wa]} דומה מאוד ל${noun} ${WHO[wb]} בצד השני (שגיאת הקלדה?)`;
  if (wa === wb && wa === 'own') return `אותו ${noun} "של התלמיד", שרשום גם כ${noun} של הורה ${tail}`;
  if (wa === wb) return wa === 'other' ? `אותו ${noun} מופיע בשני התיקים` : `אותו ${noun} ${WHO[wa]} ${tail}`;
  if (wa === 'own' || wb === 'own') return `ה${noun} של התלמיד בצד אחד הוא ה${noun} ${WHO[wa === 'own' ? wb : wa]} בצד השני ${tail}`;
  return `אותו ${noun} של ההורים ${tail}`;
}
const showContact = (kind, c) => (kind === 'phone' ? (intlPhone(c.raw) ? formatPhone(c.raw) : c.raw) : cleanText(c.raw).toLowerCase());

// ----- הקבוצות והציון -----
const STEP = 0.012;                                                                  // נקודה אחת = 1.2 אחוזים בתוך הקבוצה (12 נקודות ממלאות קבוצה)
export const BANDS = { same: [0.86, 1], likely: [0.7, 0.84], possible: [0.55, 0.69], unlikely: [0.3, 0.54], different: [0.02, 0.29] };
export const NAME_ONLY_SCORE = 0.86;
/** הנקודות של כל פרט תואם (המשקל שמוצג = נקודות × 0.012). פרט סותר קובע את הקבוצה, ומשקלו השלילי הוא לתצוגה ולסדר בלבד. */
export const POINTS = {
  birthDate: { equal: 3, close: 1.5, differs: -4 },
  firstName: { equal: 1, variant: 0.9, soft: 0.6, typo: 0.3, differs: -3 },
  lastName: { equal: 0.5, variant: 0.45, soft: 0.3, typo: 0.2, differs: -2 },
  phone: { equal: 2, close: 1 }, email: { equal: 2, close: 1 },
  family: { first: 1.5, more: 0.5, close: 0.5 },                                     // פרט קשר של הורה: הראשון 1.5, עוד שניים לכל היותר 0.5 כל אחד
  fatherName: { equal: 0.5, close: 0.3, differs: -1 }, motherName: { equal: 0.5, close: 0.3, differs: -0.5 },
  yeshiva: { equal: 0.5, close: 0.3, differs: -0.5 }, city: { equal: 0.25 },
};
const SUMMARY = {
  same: 'אותו תלמיד', nameOnly: 'שם וישיבה זהים, ואין פרט אחר להשוות', likely: 'כנראה אותו תלמיד', possible: 'אולי אותו תלמיד', unlikely: 'כנראה לא אותו תלמיד',
  brothers: 'נראים אחים: שם פרטי שונה ותאריך לידה שונה', otherName: 'שם פרטי שונה (אולי אח)', twins: 'אותו תאריך לידה ושם פרטי שונה: תאומים, או אותו תלמיד בשם אחר',
  sharedOwn: 'אותו טלפון או מייל של התלמיד, ושם פרטי שונה', namesakes: 'אותו שם ותאריך לידה שונה: שני תלמידים שונים', dateTypo: 'אותו שם ואותם פרטי קשר, ותאריך לידה שונה: אולי שגיאה בתאריך',
  otherFamily: 'שם משפחה שונה', fathers: 'אותו שם של התלמיד, ושם האב שונה', typo: 'השם שונה באות אחת: שגיאת הקלדה, או תלמיד אחר', different: 'אנשים שונים',
};

/**
 * עד כמה שתי רשומות הן אותו תלמיד. טהור: אותו קלט נותן תמיד אותה תשובה.
 * a, b: פרטים מזהים ({ firstName, lastName, nickname, birthDate, phone, email, phones, emails, fatherName, motherName, fatherPhone, motherPhone,
 *   fatherEmail, motherEmail, yeshiva (או recYeshiva), city }, ולרשומה מהמשרד גם firstNameEn, lastNameEn). שורת מועמד (applicantOut) מתאימה כמו שהיא.
 * @returns {{ score: number, reasons: { field, kind: 'equal'|'close'|'differs', code, a, b, weight, text }[], verdict: 'same'|'likely'|'possible'|'unlikely'|'different', nameOnly: boolean, summary: string }}
 */
export function score(a, b) {
  const A = prep(a), B = prep(b);
  const reasons = [];
  let points = 0;
  const add = (field, kind, code, pts, va, vb, text) => { points += pts; reasons.push({ field, kind, code, a: va ?? '', b: vb ?? '', weight: round3(pts * STEP), text: text ?? TEXT[`${field}.${code}`] ?? '' }); };

  // שמות
  let F = bestOf([A.first, A.firstEn], [B.first, B.firstEn]);
  let L = bestOf([A.last, A.lastEn], [B.last, B.lastEn], { nick: false, partial: 'part' });
  if (RANK[F.grade] < RANK.typo) {
    // הכינוי בצד אחד הוא השם הפרטי בצד השני. רק כששם פרטי ישיר אינו מתאים (differs/none): שגיאת הקלדה אמיתית
    // בשם הפרטי אינה "מתוקנת" דרך הכינוי, כי היא עשויה להעיד על אדם אחר (או אח). משווים כינוי-לשם בלבד, לא כינוי-לכינוי.
    const viaNick = better(bestOf([A.nick], [B.first, B.firstEn]), bestOf([B.nick], [A.first, A.firstEn]));
    // רק התאמה נקייה (זהה / כתיב) של הכינוי לשם הפרטי שבצד השני נחשבת "הכינוי הוא השם": התאמה רופפת (כינוי של אותה קבוצת שם,
    // כמו "מענדי" מול "מנחם" אצל אחים שחולקים מילה ראשונה) אינה מזהה שהם אותו אדם.
    if (RANK[viaNick.grade] >= RANK.variant) F = { grade: 'soft', code: 'nickfield' };
  }
  const fullA = [...A.first, ...A.last], fullB = [...B.first, ...B.last];
  if ((F.grade === 'differs' || L.grade === 'differs') && A.first.length && A.last.length && B.first.length && B.last.length) {
    const cross = [gradeNames(A.first, B.last, { nick: false }), gradeNames(A.last, B.first, { nick: false })];
    const whole = align(fullA, fullB, { nick: false });
    if (cross.every(g => RANK[g.grade] >= RANK.variant)) F = L = { grade: 'soft', code: 'swapped' };
    else if (!whole.restA && !whole.restB && whole.rels.every(r => r === 'equal' || r === 'spelling')) F = L = { grade: 'soft', code: 'order' };
  }
  const nameKind = g => (g.grade === 'equal' ? 'equal' : g.grade === 'differs' ? 'differs' : 'close');
  if (F.grade !== 'none') add('firstName', nameKind(F), F.code, POINTS.firstName[F.grade], A.show.firstName + (F.code === 'nickfield' && A.show.nickname ? ` (${A.show.nickname})` : ''), B.show.firstName + (F.code === 'nickfield' && B.show.nickname ? ` (${B.show.nickname})` : ''));
  if (L.grade !== 'none') add('lastName', nameKind(L), L.code, POINTS.lastName[L.grade], A.show.lastName, B.show.lastName);

  // תאריך לידה
  const birth = birthRel(A.birth, B.birth);
  if (birth) add('birthDate', birth.kind, birth.code, POINTS.birthDate[birth.kind], A.birth, B.birth);

  // פרטי קשר
  const contacts = { phone: compareContacts(A.phones, B.phones, phoneRel), email: compareContacts(A.emails, B.emails, emailRel) };
  let familyCount = 0;
  for (const kind of ['phone', 'email']) {
    const c = contacts[kind];
    if (c.own) add(kind, 'equal', 'equal', POINTS[kind].equal, showContact(kind, c.own.a), showContact(kind, c.own.b));
    else if (c.ownClose) add(kind, 'close', c.ownClose.code, POINTS[kind].close, showContact(kind, c.ownClose.a), showContact(kind, c.ownClose.b));
    for (const pair of c.family) {
      const pts = familyCount === 0 ? POINTS.family.first : familyCount <= 2 ? POINTS.family.more : 0;
      familyCount++;
      add(kind === 'phone' ? 'parentPhone' : 'parentEmail', 'equal', 'family', pts, showContact(kind, pair.a), showContact(kind, pair.b), familyText(kind, pair, false));
    }
    if (!c.family.length && c.familyClose.length) { const pair = c.familyClose[0]; add(kind === 'phone' ? 'parentPhone' : 'parentEmail', 'close', 'familyClose', POINTS.family.close, showContact(kind, pair.a), showContact(kind, pair.b), familyText(kind, pair, true)); }
  }
  const own = !!(contacts.phone.own || contacts.email.own);
  const ownClose = !!(contacts.phone.ownClose || contacts.email.ownClose);
  const fam = familyCount > 0;

  // הורים, ישיבה, עיר
  const father = parentRel(A.father, B.father), mother = parentRel(A.mother, B.mother);
  if (father) add('fatherName', father, father, POINTS.fatherName[father], A.show.fatherName, B.show.fatherName);
  if (mother) add('motherName', mother, mother, POINTS.motherName[mother], A.show.motherName, B.show.motherName);
  const yeshiva = A.yeshivaId && B.yeshivaId && A.yeshivaId === B.yeshivaId ? 'equal' : yeshivaRel(A.yeshiva, B.yeshiva);
  if (yeshiva) add('yeshiva', yeshiva, yeshiva, POINTS.yeshiva[yeshiva], A.show.yeshiva, B.show.yeshiva);
  if (A.city && B.city && A.city === B.city) add('city', 'equal', 'equal', POINTS.city.equal, A.show.city, B.show.city);

  // הקבוצה: כללים, לפי הסדר
  const B_ = birth?.kind ?? 'none';
  const fOk = RANK[F.grade] >= RANK.soft, lOk = RANK[L.grade] >= RANK.soft;
  const nameExact = RANK[F.grade] >= RANK.variant && RANK[L.grade] >= RANK.variant;
  const nameTypo = (F.grade === 'typo' && (lOk || L.grade === 'typo')) || (L.grade === 'typo' && fOk);
  const sparse = (!A.birth || !B.birth) && (!A.hasContacts || !B.hasContacts);      // אין תאריך לידה ואין פרטי קשר להשוות (המלצה: שם וישיבה בלבד)
  const disjoint = A.hasContacts && B.hasContacts && !own && !fam && !ownClose && !contacts.phone.familyClose.length && !contacts.email.familyClose.length;
  let verdict, why, nameOnly = false;
  if (F.grade === 'differs') {
    if (B_ === 'equal' && L.grade !== 'differs') { verdict = 'possible'; why = 'twins'; }
    else if (own && B_ !== 'differs' && L.grade !== 'differs') { verdict = 'possible'; why = 'sharedOwn'; }
    else { verdict = 'different'; why = B_ === 'differs' ? 'brothers' : 'otherName'; }
  } else if (L.grade === 'differs') {
    if (fOk && B_ === 'equal' && (own || fam)) verdict = 'likely';
    else if (fOk && (B_ === 'equal' || own)) verdict = 'possible';
    else { verdict = 'different'; why = 'otherFamily'; }
  } else if (B_ === 'differs') {
    if (nameExact && (own || fam)) { verdict = 'possible'; why = 'dateTypo'; }
    else { verdict = 'different'; why = fOk && lOk ? 'namesakes' : 'different'; }
  } else if (F.grade === 'none' || L.grade === 'none') {
    // חסר שם פרטי או שם משפחה באחד הצדדים: אין שיוך אוטומטי
    const part = fOk || lOk;
    if (part && B_ === 'equal' && (own || fam)) verdict = 'likely';
    else if (part && (B_ === 'equal' || own)) verdict = 'possible';
    else if (B_ === 'equal' && own) verdict = 'possible';
    else verdict = part && fam ? 'unlikely' : 'different';
  } else if (nameTypo) {
    why = 'typo';
    if (B_ === 'equal' || own) verdict = 'likely';
    else if (fam || B_ === 'close' || yeshiva === 'equal') verdict = 'possible';
    else verdict = 'unlikely';
  } else if (fOk && lOk) {
    if (father === 'differs') { verdict = B_ === 'equal' || own ? 'likely' : fam ? 'possible' : 'unlikely'; why = 'fathers'; }
    else if (B_ === 'equal' || own) verdict = 'same';
    else if (fam && nameExact) verdict = 'same';
    else if (fam || B_ === 'close') verdict = 'likely';
    else if (nameExact && yeshiva === 'equal' && sparse) { verdict = 'same'; nameOnly = true; }
    else if (nameExact) verdict = yeshiva === 'differs' || disjoint ? 'possible' : 'likely';
    else verdict = yeshiva === 'equal' && !disjoint ? 'likely' : yeshiva === 'differs' ? 'unlikely' : 'possible';
  } else { verdict = 'different'; }

  const [lo, hi] = BANDS[verdict];
  const value = nameOnly ? NAME_ONLY_SCORE : Math.min(hi, Math.max(lo, lo + points * STEP));
  reasons.sort((x, y) => Math.abs(y.weight) - Math.abs(x.weight));
  return { score: round3(value), reasons, verdict, nameOnly, summary: SUMMARY[nameOnly ? 'nameOnly' : why ?? verdict] ?? SUMMARY[verdict] };
}

/**
 * מה עושים עם רשימת מועמדים שקיבלו ציון: 'auto' (אחד חזק ואין שני קרוב) · 'pending' (יש על מה להסתכל) · 'none'.
 * שיוך לפי שם וישיבה בלבד דורש שלא יהיה אף מועמד אחר מעל סף ההצעה.
 * @param {{ score: number, nameOnly?: boolean }[]} scored
 */
export function decide(scored, { matchAuto = 0.85, matchSuggest = 0.55 } = {}) {
  const list = [...(scored ?? [])].sort((x, y) => y.score - x.score);
  const suggestions = list.filter(c => c.score >= matchSuggest).slice(0, 6);
  const top = suggestions[0] ?? null;
  if (!top) return { state: 'none', top: null, suggestions: [] };
  if (top.score >= matchAuto) {
    const rivals = suggestions.slice(1);
    const clear = top.nameOnly ? rivals.length === 0 : rivals.every(r => r.score < matchAuto && r.score <= top.score - 0.1);
    if (clear) return { state: 'auto', top, suggestions };
  }
  return { state: 'pending', top, suggestions };
}

// =====================================================================================================================
// חלק ב: ייבוא גיליון (המרת עמודות לשאלות), טהור
// =====================================================================================================================

const plainWords = text => cleanText(text).toLowerCase().replace(new RegExp(`[${QUOTES}()\\[\\]{},;:!?/\\\\|.*_-]`, 'g'), ' ').split(/\s+/).filter(w => w.length > 1);
const IMPORT_STOP = new Set(['של', 'את', 'נא', 'אם', 'יש', 'באם', 'שם', 'the', 'of']);
function textSimilarity(a, b) {
  const A = new Set(plainWords(a).filter(w => !IMPORT_STOP.has(w))), B = new Set(plainWords(b).filter(w => !IMPORT_STOP.has(w)));
  if (!A.size || !B.size) return 0;
  if (plainWords(a).join(' ') === plainWords(b).join(' ')) return 1;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return 0.6 * (both / (A.size + B.size - both)) + 0.4 * (both / Math.min(A.size, B.size));
}
const MAIL = /מייל|אימייל|דוא"?ל|e-?mail/i, TEL = /טלפון|נייד|פלאפון|סלולר|phone|cell|mobile/i, DAD = /(^|\s)(ה?אב|אבא|father)(\s|$)/i, MOM = /(^|\s)(ה?אם|אמא|mother)(\s|$)/i;
/** איזה פרט מזהה כותרת של עמודה מתארת (לפי מילים מוכרות), או null */
function roleOfHeader(header) {
  const h = cleanText(header).replace(new RegExp(`[${QUOTES}]`, 'g'), '');
  if (/^(timestamp|חותמת זמן|זמן שליחה|תאריך שליחה)$/i.test(h)) return '@time';
  if (MAIL.test(h)) return DAD.test(h) ? 'fatherEmail' : MOM.test(h) ? 'motherEmail' : /ממליץ|חתימה/.test(h) ? 'recEmail' : 'email';
  if (TEL.test(h)) return DAD.test(h) ? 'fatherPhone' : MOM.test(h) ? 'motherPhone' : /ממליץ/.test(h) ? 'recPhone' : 'phone';
  if (/לידה|birth/i.test(h)) return 'birthDate';
  if (/כינוי|nickname/i.test(h)) return 'nickname';
  if (/משפחה|last ?name|surname/i.test(h)) return 'lastName';
  if (/פרטי|first ?name/i.test(h)) return 'firstName';
  if (/^שם האב|^האב$|father'?s? name/i.test(h)) return 'fatherName';
  if (/^שם האם|mother'?s? name/i.test(h)) return 'motherName';
  if (/עיר|city/i.test(h)) return 'city';
  if (/ישיבה.*קטנה|קטנה/.test(h)) return 'yeshivaKetana';
  if (/חתימה/.test(h)) return 'recName';
  if (/^ישיבת$|^ישיבה$/.test(h)) return 'recYeshiva';
  if (/ישיבה.*גדולה|באיזה ישיבה|yeshiva/i.test(h)) return 'yeshiva';
  if (/חבר/.test(h)) return 'friends';
  return null;
}
/** היעדים האפשריים לעמודה: כל שאלה שיש לה תשובה (חוץ מקבצים), כל שורה של טבלת דירוג, ומועד המילוי */
export function importTargets(def) {
  const out = [{ key: '@time', label: 'מועד המילוי (חותמת זמן)', type: 'time' }];
  for (const item of inputItems(def)) {
    if (item.type === 'photo' || item.type === 'file') continue;
    if (item.type === 'grid') { for (const row of item.rows ?? []) out.push({ key: `${item.id}.${row.id}`, label: `${item.label}: ${row.label}`, type: 'gridrow', match: row.label }); continue; }
    out.push({ key: item.id, label: item.label, type: item.type, role: item.role ?? null, required: !!item.required });
  }
  return out;
}
/** התאמה אוטומטית של כותרות לשאלות: לפי הפרט המזהה שהכותרת מתארת, ואחר כך לפי דמיון הנוסח. כל שאלה מקבלת עמודה אחת לכל היותר. */
export function guessImportMapping(headers, targets) {
  const pairs = [];
  headers.forEach((h, col) => {
    const role = roleOfHeader(h);
    for (const t of targets) {
      let s = Math.max(textSimilarity(h, t.label), t.match ? textSimilarity(h, t.match) : 0);
      if (role && (t.key === role || t.role === role || (role === 'recYeshiva' && t.role === 'yeshiva'))) s = Math.max(s, t.role === role || t.key === role ? 0.95 : 0.7);
      if (s >= 0.45) pairs.push({ col, key: t.key, s });
    }
  });
  pairs.sort((x, y) => y.s - x.s || x.col - y.col);
  const mapping = {}, used = new Set();
  for (const p of pairs) { if (mapping[p.col] !== undefined || used.has(p.key)) continue; mapping[p.col] = p.key; used.add(p.key); }
  return mapping;
}
function parseSheetDate(text, order = 'dmy') {
  const s = cleanText(text);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  let y, m, d;
  if (iso) [, y, m, d] = iso.map(Number);
  else {
    const x = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/.exec(s);
    if (!x) return null;
    let [p, q] = [Number(x[1]), Number(x[2])];
    y = Number(x[3]);
    if (y < 100) y += y > 40 ? 1900 : 2000;
    if ((order === 'mdy' && q <= 31 && p <= 12) || p > 31 || (q > 12 && p <= 12)) [p, q] = [q, p];
    [d, m] = [p, q];
  }
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2100)) return null;
  const out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${out}T12:00:00Z`).toISOString().slice(0, 10) === out ? out : null;
}
function parseSheetTime(text, order) {
  const s = cleanText(text);
  const date = parseSheetDate(s, order);
  if (!date) return null;
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s.replace(/^\S+\s*/, ''));
  const at = new Date(`${date}T${t ? `${t[1].padStart(2, '0')}:${t[2]}:${t[3] ?? '00'}` : '12:00:00'}Z`);
  return Number.isNaN(at.getTime()) ? null : at;
}
const sameLabel = (x, y) => plainWords(x).join(' ') === plainWords(y).join(' ');
function optionOf(item, text) {
  const t = cleanText(text);
  const opts = item.options ?? [];
  const exact = opts.find(o => sameLabel(o.label, t) || o.id === t);
  if (exact) return exact.id;
  const yes = opts.find(o => o.id === 'yes' || sameLabel(o.label, 'כן')), no = opts.find(o => o.id === 'no' || sameLabel(o.label, 'לא'));
  if (yes && no && opts.length <= 3) {
    if (/^(לא|אין|no|false)(\s|[.,!]|$)/i.test(t)) return no.id;
    if (/^(כן|יש|yes|true)(\s|[.,!]|$)/i.test(t)) return yes.id;
  }
  const part = opts.filter(o => plainWords(o.label).length && plainWords(t).join(' ').includes(plainWords(o.label).join(' ')));
  if (part.length === 1) return part[0].id;
  return item.allowOther ? `other:${t.slice(0, 300)}` : null;
}
/**
 * שורה מהגיליון → תשובות לפי הגדרת הטופס. ערך שלא ניתן להמיר (טלפון או מייל שבור, אפשרות שלא קיימת) נשמט ונרשם ב־warnings.
 * @returns {{ answers: object, time: Date | null, warnings: { key, label, value, why }[] }}
 */
export function convertImportRow(def, mapping, cells, { dateOrder = 'dmy' } = {}) {
  const items = new Map(inputItems(def).map(i => [i.id, i]));
  const answers = {}, warnings = [];
  let time = null;
  const warn = (item, value, why) => warnings.push({ key: item.id, label: item.label, value: String(value).slice(0, 80), why });
  for (const [col, key] of Object.entries(mapping ?? {})) {
    const raw = cleanText(cells[Number(col)]);
    if (!raw || !key) continue;
    if (key === '@time') { time = parseSheetTime(raw, dateOrder); continue; }
    const [id, rowId] = String(key).split('.');
    const item = items.get(id);
    if (!item) continue;
    if (item.type === 'grid') {
      const scale = (item.scale ?? []).find(s => sameLabel(s.label, raw) || s.id === raw);
      if (scale && rowId) (answers[id] ??= {})[rowId] = scale.id; else warn(item, raw, 'ערך שאינו בסולם');
    } else if (item.type === 'phone') {
      const digits = raw.replace(/\D/g, '');
      if (!digits) continue;                                                           // "אין", "לא רלוונטי"
      const p = intlPhone(raw) ?? (/^5\d{8}$/.test(digits) ? intlPhone(`0${digits}`) : null) ?? (/^9720\d{8,9}$/.test(digits) ? intlPhone(`+972${digits.slice(4)}`) : null);
      if (p) answers[id] = p; else warn(item, raw, 'מספר טלפון לא תקין');
    } else if (item.type === 'email') {
      const e = raw.replace(/\s+/g, '').toLowerCase();
      if (validEmail(e)) answers[id] = e; else if (/[@.]/.test(e) || /[a-z]{3}/.test(e) || /\d{5,}/.test(e)) warn(item, raw, 'כתובת מייל לא תקינה');
    } else if (item.type === 'date') {
      const d = parseSheetDate(raw, dateOrder);
      if (d) answers[id] = d; else warn(item, raw, 'תאריך לא מובן');
    } else if (item.type === 'choice' || item.type === 'select') {
      const o = optionOf(item, raw);
      if (o) answers[id] = o; else warn(item, raw, 'אין אפשרות כזאת בשאלה');
    } else if (item.type === 'multi') {
      const list = raw.split(/[,;\n]+/).map(s => optionOf(item, s)).filter(Boolean);
      if (list.length) answers[id] = [...new Set(list)]; else warn(item, raw, 'אין אפשרות כזאת בשאלה');
    } else if (item.type === 'consent') {
      if (!/^(false|לא|0|no)$/i.test(raw)) answers[id] = true;
    } else if (item.type === 'number') {
      const n = Number(raw.replace(',', '.'));
      if (Number.isFinite(n)) answers[id] = n; else warn(item, raw, 'לא מספר');
    } else if (item.type === 'text' || item.type === 'longtext') answers[id] = raw;
  }
  return { answers, time, warnings };
}

// =====================================================================================================================
// חלק ג: המסד, הנתיבים, ההזמנות והייבוא
// =====================================================================================================================

const STUDENT_KEYS = ['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherEmail', 'motherEmail', 'fatherPhone', 'motherPhone', 'city', 'country', 'yeshiva'];
const BRIEF_KEYS = ['id', 'no', 'season', ...STUDENT_KEYS, 'phones', 'emails', 'yeshivaId', 'stage', 'photoFile', 'grade', 'decision', 'studentId', 'mergedInto', 'createdAt'];
const POOL_SQL = `SELECT id, no, season, first_name, last_name, nickname, birth_date, phone, email, phones, emails, father_name, mother_name, father_email, mother_email, father_phone, mother_phone,
  city, country, yeshiva, yeshiva_id, stage, photo_file, grade, decision, student_id, merged_into, created_at FROM adm_applicants`;
const brief = a => Object.fromEntries(BRIEF_KEYS.map(k => [k, a[k] ?? null]));
const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length);
const uniq = list => [...new Set(list.filter(v => v != null && v !== ''))];
const text = (v, max = 200) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const idOf = (v, what = 'מזהה') => { const s = String(v ?? '').trim(); if (!s || s.length > 120) throw fail(400, `חסר ${what}`); return s; };
const INVITE_DAYS = 30;
const IMPORT_TTL = 45 * 60_000;
const IMPORTS = new Map();                                                           // id → { headers, rows, lines, formId, by, at, name } (בזיכרון בלבד, לזמן קצר)
const JOBS = new Map();                                                              // id → מצב ריצת ייבוא

/** הפרטים של התלמיד שבטופס או ברשומה, כפי שנכנסים לשורת המועמד (בלי פרטי הממליץ) */
function studentIdent(ident = {}, { recommendation = false } = {}) {
  const out = {};
  for (const k of STUDENT_KEYS) if (!empty(ident[k])) out[k] = ident[k];
  if (!out.yeshiva && !empty(ident.recYeshiva)) out.yeshiva = ident.recYeshiva;
  if (!recommendation && !empty(ident.photo)) out.photo = ident.photo;
  out.phones = uniq([...(ident.phones ?? [])]);
  out.emails = uniq([...(ident.emails ?? [])]);
  return out;
}
const reasonsBrief = reasons => (reasons ?? []).filter(r => r.kind !== 'differs' || r.weight <= -0.05).slice(0, 8).map(r => ({ field: r.field, kind: r.kind, text: r.text }));
// תיאור של סיבה למסך: כל פרט תואם צריך משפט עברי קריא. גם סיבות שנשמרו בלי text (נתוני הדגמה / רשומות ישנות) מקבלות ניסוח כאן.
const FIELD_LABELS = { birthDate: 'תאריך לידה', firstName: 'שם פרטי', lastName: 'שם משפחה', nickname: 'כינוי', fatherName: 'שם האב', motherName: 'שם האם',
  yeshiva: 'ישיבה', city: 'עיר', phone: 'טלפון', email: 'מייל', parentPhone: 'טלפון של הורה', parentEmail: 'מייל של הורה' };
const KIND_WORDS = { equal: 'זהה', close: 'דומה', differs: 'שונה' };
const reasonText = r => r?.text || TEXT[`${r?.field}.${r?.code}`] || `${FIELD_LABELS[r?.field] ?? r?.field ?? 'פרט'} ${KIND_WORDS[r?.kind] ?? ''}`.trim();
/** מוודאים שלכל סיבה המוצגת בתור/בכרטיס יש משפט עברי (text), גם אם נשמרה בלעדיו */
const withText = reasons => (reasons ?? []).map(r => (r && r.text ? r : { ...r, text: reasonText(r ?? {}) }));

export function admMatch(ctx) {
  const { db, cipher } = ctx;
  const nowDate = () => (ctx.now ? ctx.now() : new Date());
  const settingsOf = q => admSettings(q ?? db);
  const busy = new Set();

  // ----- קריאה -----
  const loadPool = async (q, season) => (await q.query(`${POOL_SQL} WHERE season = $1 AND merged_into IS NULL ORDER BY no`, [season])).rows.map(applicantOut);
  async function target(q, applicantId) {
    let a = await loadApplicant(q, applicantId);
    for (let hop = 0; a?.mergedInto && hop < 5; hop++) a = await loadApplicant(q, a.mergedInto);
    if (!a) throw fail(404, 'המועמד לא נמצא');
    return a;
  }
  const submissionRow = async (q, id) => (await q.query(`SELECT s.*, f.kind AS form_kind, f.title AS form_title, f.settings AS form_settings FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.id = $1`, [id])).rows[0] ?? null;
  const officeRow = async (q, id) => (await q.query('SELECT * FROM adm_office_records WHERE id = $1', [id])).rows[0] ?? null;
  const rejectedFor = async (q, kind, sourceId) => new Set((await q.query(`SELECT applicant_id FROM adm_suggestions WHERE kind = $1 AND source_id = $2 AND status = 'rejected'`, [kind, sourceId])).rows.map(r => r.applicant_id));
  const scoreAll = (ident, pool, skip = new Set()) => pool.filter(a => !skip.has(a.id)).map(a => ({ applicant: a, ...score(ident, a) })).filter(c => c.score >= 0.3);
  const lockSeason = (q, season) => q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`adm-match:${season}`]);

  // ----- הצעות -----
  async function suggest(q, kind, sourceId, c) {
    if (kind === 'duplicate') {
      const back = (await q.query(`SELECT 1 FROM adm_suggestions WHERE kind = 'duplicate' AND source_id = $1 AND applicant_id = $2`, [c.applicant.id, sourceId])).rows[0];
      if (back) return false;
    }
    const row = (await q.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (kind, source_id, applicant_id) DO UPDATE SET score = EXCLUDED.score, reasons = EXCLUDED.reasons WHERE adm_suggestions.status = 'open'
      RETURNING (xmax = 0) AS inserted`, [kind, sourceId, c.applicant.id, c.score, JSON.stringify(c.reasons)])).rows[0];
    return !!row?.inserted;
  }
  /** רישום של שיוך שנעשה: הציון, הסיבות ומי החליט ('auto' או מזהה משתמש). הצעות פתוחות אחרות של אותו מקור נסגרות. */
  async function recordLink(q, kind, sourceId, applicantId, { score: s = 1, reasons = [], by = 'auto', human = false }) {
    await q.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons, status, decided_by, decided_at) VALUES ($1,$2,$3,$4,$5,'confirmed',$6,now())
      ON CONFLICT (kind, source_id, applicant_id) DO UPDATE SET score = EXCLUDED.score, reasons = EXCLUDED.reasons, status = 'confirmed', decided_by = EXCLUDED.decided_by, decided_at = now()`,
      [kind, sourceId, applicantId, s, JSON.stringify(reasons), by]);
    if (human) await q.query(`UPDATE adm_suggestions SET status = 'rejected', decided_by = $4, decided_at = now() WHERE kind = $1 AND source_id = $2 AND status = 'open' AND applicant_id <> $3`, [kind, sourceId, applicantId, by]);
    else await q.query(`DELETE FROM adm_suggestions WHERE kind = $1 AND source_id = $2 AND status = 'open' AND applicant_id <> $3`, [kind, sourceId, applicantId]);
  }
  const markRejected = (q, kind, sourceId, applicantId, by) => q.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons, status, decided_by, decided_at) VALUES ($1,$2,$3,0,'[]','rejected',$4,now())
    ON CONFLICT (kind, source_id, applicant_id) DO UPDATE SET status = 'rejected', decided_by = EXCLUDED.decided_by, decided_at = now()`, [kind, sourceId, applicantId, by]);

  // ----- ממליצים -----
  const recommenderOut = r => ({ id: r.id, name: r.name, role: r.role ?? '', yeshiva: r.yeshiva ?? '', yeshivaId: r.yeshiva_id ?? null, phones: r.phones ?? [], emails: r.emails ?? [], trusted: !!r.trusted, note: r.note ?? '', createdAt: r.created_at, updatedAt: r.updated_at });
  /** הממליץ של המלצה, לפי טלפון או מייל שאומתו בקוד (ובטופס שהוקלד בידי הצוות, יובא, או שאינו דורש אימות: גם לפי מה שנכתב בו) */
  async function findRecommender(q, row) {
    if (row.recommender_id) { const r = (await q.query('SELECT * FROM adm_recommenders WHERE id = $1', [row.recommender_id])).rows[0]; if (r) return r; }
    const ident = row.ident ?? {};
    const typedCounts = row.source !== 'public' || (row.form_settings?.verify ?? 'start') === 'none';
    const verified = (row.contacts ?? []).filter(c => c.verifiedAt);
    const phones = uniq([...verified.filter(c => c.kind === 'phone').map(c => c.value), typedCounts ? ident.recPhone : null]).map(phoneKey).filter(Boolean);
    const emails = uniq([...verified.filter(c => c.kind === 'email').map(c => c.value), typedCounts ? ident.recEmail : null]).map(emailKey).filter(Boolean);
    if (!phones.length && !emails.length) return null;
    for (const r of (await q.query('SELECT * FROM adm_recommenders ORDER BY created_at')).rows) {
      if ((r.phones ?? []).some(p => { const k = phoneKey(p); return k && phones.some(x => phoneRel(x, k)?.kind === 'equal'); })) return r;
      if ((r.emails ?? []).some(e => { const k = emailKey(e); return k && emails.includes(k); })) return r;
    }
    return null;
  }

  // ----- שיוך וניתוק -----
  /** מה שנלקח מרשומה שנותקה יוצא מהתיק: שדה שערכו הגיע רק ממנה חוזר לערך של מקור אחר שנשאר בתיק (או מתרוקן). מחזיר מה שונה. */
  async function withdrawIdent(q, a, gone, remaining) {
    if (!remaining.length) return {};
    const sets = [], vals = [a.id], cleared = {};
    const put = (column, value) => { vals.push(value); sets.push(`${column} = $${vals.length}`); };
    const next = { ...a };
    for (const key of STUDENT_KEYS) {
      const v = gone[key];
      if (empty(v) || String(a[key] ?? '') !== String(v) || remaining.some(r => String(r[key] ?? '') === String(v))) continue;
      const alt = remaining.map(r => r[key]).find(x => !empty(x)) ?? null;
      if ((key === 'firstName' || key === 'lastName') && alt == null) continue;        // תיק לא נשאר בלי שם
      put(columnOf(key), key === 'firstName' || key === 'lastName' ? alt ?? '' : alt);
      cleared[key] = { from: v, to: alt };
      next[key] = alt;
    }
    for (const list of ['phones', 'emails']) {
      const keep = new Set([...remaining.flatMap(r => r[list] ?? []), ...(list === 'phones' ? [next.phone, next.fatherPhone, next.motherPhone, a.assemblyPhone] : [next.email, next.fatherEmail, next.motherEmail])].filter(Boolean));
      const out = (a[list] ?? []).filter(v => keep.has(v) || !(gone[list] ?? []).includes(v));
      if (out.length !== (a[list] ?? []).length) { put(list, out); cleared[list] = { removed: (a[list] ?? []).filter(v => !out.includes(v)) }; }
    }
    if (sets.length) await q.query(`UPDATE adm_applicants SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
    return cleared;
  }
  /** הפרטים של שאר המקורות שבתיק (חוץ מאחד), לשחזור אחרי ניתוק */
  async function otherSources(q, applicantId, { exceptSubmission = null, exceptOffice = null } = {}) {
    const subs = (await q.query(`SELECT s.id, s.ident, f.kind FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = $1 AND s.status = 'submitted' ORDER BY (f.kind = 'applicant') DESC, s.submitted_at`, [applicantId])).rows
      .filter(r => r.id !== exceptSubmission).map(r => studentIdent(r.ident, { recommendation: r.kind === 'recommendation' }));
    const office = (await q.query('SELECT id, ident FROM adm_office_records WHERE applicant_id = $1', [applicantId])).rows.filter(r => r.id !== exceptOffice).map(r => studentIdent(r.ident));
    return [...subs, ...office];
  }
  async function detachSubmission(q, row, { me = null, movedTo = null } = {}) {
    const a = await loadApplicant(q, row.applicant_id);
    await q.query(`UPDATE adm_submissions SET applicant_id = NULL, link_state = 'unmatched', updated_at = now() WHERE id = $1`, [row.id]);
    if (!a) return { applicantId: null, orphan: false };
    await markRejected(q, 'submission', row.id, a.id, me?.id ?? 'auto');
    const remaining = await otherSources(q, a.id, { exceptSubmission: row.id });
    const cleared = await withdrawIdent(q, a, studentIdent(row.ident, { recommendation: row.form_kind === 'recommendation' }), remaining);
    await logEvent(q, a.id, 'submission.unlinked', { submissionId: row.id, formKind: row.form_kind, formTitle: row.form_title, movedTo, cleared }, { actor: me ? 'staff' : 'system', userId: me?.id ?? null });
    return { applicantId: a.id, orphan: !remaining.length };
  }
  async function attachSubmission(q, row, applicantId, state, { me = null, userId = null, score: s = 1, reasons = [], how = 'auto' } = {}) {
    const a = await target(q, applicantId);
    const touched = [a.id];
    let moved = null;
    if (row.applicant_id && row.applicant_id !== a.id) { moved = await detachSubmission(q, row, { me, movedTo: a.id }); if (moved.applicantId) touched.push(moved.applicantId); }
    const kind = row.form_kind;
    const had = (await q.query(`SELECT count(*)::int AS n FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = $1 AND s.status = 'submitted' AND f.kind = 'applicant' AND s.id <> $2`, [a.id, row.id])).rows[0].n;
    await q.query('UPDATE adm_submissions SET applicant_id = $2, link_state = $3, updated_at = now() WHERE id = $1', [row.id, a.id, state]);
    await recordLink(q, 'submission', row.id, a.id, { score: s, reasons, by: how === 'auto' ? 'auto' : me?.id ?? userId ?? 'auto', human: how !== 'auto' });
    // השאלון הראשון בתיק שנפתח מהמלצה או מהמשרד: מה שהתלמיד כתב על עצמו גובר על מה שנכתב עליו
    const first = kind === 'applicant' && !had;
    await applyIdent(q, a.id, studentIdent(row.ident, { recommendation: kind === 'recommendation' }), { overwrite: first && state !== 'new' && how !== 'given' });
    const rec = kind === 'recommendation' ? (row.ident?.recName ?? null) : null;
    await logEvent(q, a.id, 'submission.linked', { submissionId: row.id, formKind: kind, formTitle: row.form_title, state, how, score: round3(Number(s)), second: kind === 'applicant' && had > 0, by: rec, reasons: reasonsBrief(reasons) },
      { actor: me || userId ? 'staff' : 'system', userId: me?.id ?? userId ?? null });
    return { applicantId: a.id, touched, moved };
  }
  async function attachOffice(q, row, applicantId, state, { me = null, score: s = 1, reasons = [], how = 'auto' } = {}) {
    const a = await target(q, applicantId);
    const touched = [a.id];
    if (row.applicant_id && row.applicant_id !== a.id) { const m = await detachOffice(q, row, { me, movedTo: a.id }); if (m.applicantId) touched.push(m.applicantId); }
    await q.query('UPDATE adm_office_records SET applicant_id = $2, link_state = $3 WHERE id = $1', [row.id, a.id, state]);
    await recordLink(q, 'office', row.id, a.id, { score: s, reasons, by: how === 'auto' ? 'auto' : me?.id ?? 'auto', human: how !== 'auto' });
    await applyIdent(q, a.id, studentIdent(row.ident));
    await q.query(`UPDATE adm_applicants SET track = 'office' WHERE id = $1 AND track IS NULL`, [a.id]);
    await logEvent(q, a.id, 'office.linked', { recordId: row.id, state, how, score: round3(Number(s)), reasons: reasonsBrief(reasons) }, { actor: me ? 'staff' : 'system', userId: me?.id ?? null });
    return { applicantId: a.id, touched };
  }
  async function detachOffice(q, row, { me = null, movedTo = null } = {}) {
    const a = await loadApplicant(q, row.applicant_id);
    await q.query(`UPDATE adm_office_records SET applicant_id = NULL, link_state = 'unmatched' WHERE id = $1`, [row.id]);
    if (!a) return { applicantId: null, orphan: false };
    await markRejected(q, 'office', row.id, a.id, me?.id ?? 'auto');
    const remaining = await otherSources(q, a.id, { exceptOffice: row.id });
    const cleared = await withdrawIdent(q, a, studentIdent(row.ident), remaining);
    await logEvent(q, a.id, 'office.unlinked', { recordId: row.id, movedTo, cleared }, { actor: me ? 'staff' : 'system', userId: me?.id ?? null });
    return { applicantId: a.id, orphan: !remaining.length };
  }

  // ----- שיוך של טופס שנשלח -----
  async function linkSubmissionTx(q, submissionId, { userId = null } = {}) {
    const row = await submissionRow(q, submissionId);
    if (!row) return { applicantId: null, state: 'unmatched', touched: [] };
    if (row.status !== 'submitted') return { applicantId: row.applicant_id ?? null, state: row.applicant_id ? 'confirmed' : 'unmatched', touched: [] };
    const kind = row.form_kind;
    const settings = await settingsOf(q);
    let known = true;
    if (kind === 'recommendation') {
      const rec = await findRecommender(q, row);
      if (rec && rec.id !== row.recommender_id) { await q.query('UPDATE adm_submissions SET recommender_id = $2 WHERE id = $1', [row.id, rec.id]); row.recommender_id = rec.id; }
      known = !!rec?.trusted || row.source === 'invite' || row.source === 'staff';
    }
    // טופס שכבר משויך (הזמנה אישית, טופס שהצוות הקליד לתוך תיק, או קריאה חוזרת): בלי ניקוד
    if (row.applicant_id) {
      const a = await target(q, row.applicant_id);
      const logged = (await q.query(`SELECT 1 FROM adm_events WHERE applicant_id = $1 AND kind = 'submission.linked' AND data->>'submissionId' = $2 LIMIT 1`, [a.id, row.id])).rows.length > 0;
      if (logged && a.id === row.applicant_id) { await applyIdent(q, a.id, studentIdent(row.ident, { recommendation: kind === 'recommendation' })); return { applicantId: a.id, state: 'confirmed', touched: [a.id] }; }
      const how = row.source === 'invite' ? 'invite' : 'given';
      const state = ['auto', 'confirmed'].includes(row.link_state) ? row.link_state : 'confirmed';
      const r = await attachSubmission(q, { ...row, applicant_id: a.id }, a.id, state, { userId, how, score: 1, reasons: [] });
      return { applicantId: r.applicantId, state: 'confirmed', touched: r.touched };
    }
    await lockSeason(q, row.season);
    const ident = { ...(row.ident ?? {}) };
    const pool = await loadPool(q, row.season);
    const d = decide(scoreAll(ident, pool, await rejectedFor(q, 'submission', row.id)), settings);

    if (kind === 'applicant') {
      if (d.state === 'auto') { const r = await attachSubmission(q, row, d.top.applicant.id, 'auto', { userId, score: d.top.score, reasons: d.top.reasons }); return { applicantId: r.applicantId, state: 'auto', touched: r.touched }; }
      // שאלון שהמנהל ניתק בעבר (link_state 'unmatched') אינו פותח תיק חדש מעצמו: החלטתו נזכרת, והוא ממתין עד שהמנהל יפתח לו תיק ידנית
      if (row.link_state === 'unmatched') return { applicantId: null, state: 'unmatched', touched: [] };
      // אין התאמה ודאית: תיק חדש. מי שדומה לו נכנס לתור "חשד לכפילות", והמנהל מחליט אם למזג.
      const a = await createApplicant(q, { season: row.season, ident: studentIdent(ident), createdBy: userId, source: row.source === 'import' ? 'import' : 'submission', actor: userId ? 'staff' : 'applicant' });
      await q.query(`UPDATE adm_submissions SET applicant_id = $2, link_state = 'auto', updated_at = now() WHERE id = $1`, [row.id, a.id]);
      await logEvent(q, a.id, 'submission.linked', { submissionId: row.id, formKind: kind, formTitle: row.form_title, state: 'new', how: 'new' }, { actor: userId ? 'staff' : 'system', userId });
      const touched = [a.id];
      for (const c of d.suggestions) {
        if (!(await suggest(q, 'duplicate', a.id, c))) continue;
        const data = { score: c.score, summary: c.summary };
        await logEvent(q, a.id, 'duplicate.suspected', { ...data, otherId: c.applicant.id, otherNo: c.applicant.no, otherName: applicantName(c.applicant) }, { actor: 'system' });
        await logEvent(q, c.applicant.id, 'duplicate.suspected', { ...data, otherId: a.id, otherNo: a.no, otherName: applicantName(a) }, { actor: 'system' });
      }
      return { applicantId: a.id, state: 'new', touched };
    }
    // המלצה (או טופס אחר): שיוך לבד רק כשההתאמה חזקה, ובהמלצה גם רק מממליץ מוכר. אחרת ממתינה לבדיקה.
    if (d.state === 'auto' && known) { const r = await attachSubmission(q, row, d.top.applicant.id, 'auto', { userId, score: d.top.score, reasons: d.top.reasons }); return { applicantId: r.applicantId, state: 'auto', touched: r.touched }; }
    if (d.state === 'none') { await q.query(`UPDATE adm_submissions SET link_state = 'unmatched', updated_at = now() WHERE id = $1 AND link_state <> 'unmatched'`, [row.id]); return { applicantId: null, state: 'unmatched', touched: [] }; }
    await q.query(`UPDATE adm_submissions SET link_state = 'pending', updated_at = now() WHERE id = $1 AND link_state <> 'pending'`, [row.id]);
    for (const c of d.suggestions) await suggest(q, 'submission', row.id, c);
    return { applicantId: null, state: 'pending', touched: [] };
  }
  async function linkOfficeTx(q, recordId) {
    const row = await officeRow(q, recordId);
    if (!row) return { applicantId: null, state: 'unmatched', touched: [] };
    if (row.applicant_id) { const a = await target(q, row.applicant_id); await applyIdent(q, a.id, studentIdent(row.ident)); return { applicantId: a.id, state: 'confirmed', touched: [a.id] }; }
    await lockSeason(q, row.season);
    const settings = await settingsOf(q);
    const d = decide(scoreAll(row.ident ?? {}, await loadPool(q, row.season), await rejectedFor(q, 'office', row.id)), settings);
    if (d.state === 'auto') { const r = await attachOffice(q, row, d.top.applicant.id, 'auto', { score: d.top.score, reasons: d.top.reasons }); return { applicantId: r.applicantId, state: 'auto', touched: r.touched }; }
    if (d.state === 'none') { await q.query(`UPDATE adm_office_records SET link_state = 'unmatched' WHERE id = $1 AND link_state <> 'unmatched'`, [row.id]); return { applicantId: null, state: 'unmatched', touched: [] }; }
    await q.query(`UPDATE adm_office_records SET link_state = 'pending' WHERE id = $1 AND link_state <> 'pending'`, [row.id]);
    for (const c of d.suggestions) await suggest(q, 'office', row.id, c);
    return { applicantId: null, state: 'pending', touched: [] };
  }
  const settle = async (touched, userId = null) => { for (const id of new Set(touched ?? [])) await recompute(db, id, { now: ctx.now, userId }); };

  /**
   * טופס שנשלח: שיוך למועמד קיים, פתיחת תיק חדש, או המתנה בתור הבדיקה. נקרא אחרי שהסטטוס כבר 'submitted'.
   * שאלון: התאמה ודאית אחת → מצטרף לתיק ('auto'); אחרת תיק חדש ('new'), ואם יש דומים: הצעות "חשד לכפילות".
   * המלצה: כבר משויכת (הזמנה) → 'confirmed'; התאמה ודאית מממליץ מוכר → 'auto'; יש דומים → 'pending'; אין → 'unmatched' (ותיבדק שוב כשיופיע מועמד).
   * @returns {Promise<{ applicantId: string | null, state: 'new' | 'auto' | 'confirmed' | 'pending' | 'unmatched' }>}
   */
  async function linkSubmission(submissionId, { userId = null } = {}) {
    const r = await db.tx(q => linkSubmissionTx(q, String(submissionId ?? ''), { userId }));
    await settle(r.touched, userId);
    return { applicantId: r.applicantId, state: r.state };
  }
  /** רשומה מהמשרד הגשמי: אותו כלל כמו המלצה. @returns {Promise<{ applicantId: string | null, state: 'auto' | 'confirmed' | 'pending' | 'unmatched' }>} */
  async function linkOffice(recordId) {
    const r = await db.tx(q => linkOfficeTx(q, String(recordId ?? '')));
    await settle(r.touched);
    return { applicantId: r.applicantId, state: r.state };
  }

  /**
   * מועמד שנוסף או שפרטיו התמלאו: מה שממתין בלי שיוך נבדק שוב מולו (זול: ציון אחד לכל רשומה ממתינה, ורק מי שעובר את סף ההצעה נבדק במלואו),
   * נבדק אם הוא עצמו כפול של מועמד אחר, ונבדק אם טופס ששויך לבד למועמד אחר לפי שם וישיבה בלבד מתאים גם לו (אז עולה שאלה למנהל).
   */
  async function rescoreFor(applicantId) {
    const a = await loadApplicant(db, applicantId);
    if (!a || a.mergedInto) return { linked: 0 };
    const settings = await settingsOf();
    let linked = 0;
    const waiting = (await db.query(`SELECT s.id, s.ident, f.kind AS form_kind FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id
      WHERE s.status = 'submitted' AND s.applicant_id IS NULL AND s.season = $1 AND s.link_state IN ('pending', 'unmatched', 'none')`, [a.season])).rows;
    for (const w of waiting) {
      if (score(w.ident ?? {}, a).score < settings.matchSuggest) continue;
      const r = await linkSubmission(w.id);
      if (r.applicantId) { linked++; await ctx.emit?.('submission.received', r.applicantId, { submissionId: w.id, formKind: w.form_kind, late: true }); }
    }
    for (const w of (await db.query(`SELECT id, ident FROM adm_office_records WHERE applicant_id IS NULL AND season = $1`, [a.season])).rows) {
      if (score(w.ident ?? {}, a).score < settings.matchSuggest) continue;
      const r = await linkOffice(w.id);
      if (r.applicantId) { linked++; await ctx.emit?.('office.record', r.applicantId, { recordId: w.id, late: true }); }
    }
    await db.tx(async q => {
      const pool = (await loadPool(q, a.season)).filter(x => x.id !== a.id);
      const known = new Set((await q.query(`SELECT source_id AS x, applicant_id AS y FROM adm_suggestions WHERE kind = 'duplicate' AND (source_id = $1 OR applicant_id = $1)`, [a.id])).rows.flatMap(r => [r.x, r.y]));
      for (const c of scoreAll(a, pool, known).filter(c => c.score >= settings.matchSuggest).sort((x, y) => y.score - x.score).slice(0, 5)) {
        if (!(await suggest(q, 'duplicate', a.id, c))) continue;
        await logEvent(q, a.id, 'duplicate.suspected', { score: c.score, summary: c.summary, otherId: c.applicant.id, otherNo: c.applicant.no, otherName: applicantName(c.applicant) }, { actor: 'system' });
        await logEvent(q, c.applicant.id, 'duplicate.suspected', { score: c.score, summary: c.summary, otherId: a.id, otherNo: a.no, otherName: applicantName(a) }, { actor: 'system' });
      }
      // טפסים ששויכו לבד למועמד אחר בלי תאריך לידה ובלי פרט קשר משותף: אם המועמד הזה מתאים באותה מידה, שואלים את המנהל
      const autos = (await q.query(`SELECT g.source_id, g.applicant_id, g.score, g.reasons, s.ident FROM adm_suggestions g JOIN adm_submissions s ON s.id = g.source_id
        WHERE g.kind = 'submission' AND g.status = 'confirmed' AND g.decided_by = 'auto' AND s.season = $1 AND s.applicant_id = g.applicant_id AND g.applicant_id <> $2`, [a.season, a.id])).rows;
      for (const g of autos) {
        if ((g.reasons ?? []).some(r => r.kind === 'equal' && ['birthDate', 'phone', 'email', 'parentPhone', 'parentEmail'].includes(r.field))) continue;
        const c = score(g.ident ?? {}, a);
        if (c.score < settings.matchSuggest || c.score < Number(g.score) - 0.1) continue;
        await suggest(q, 'submission', g.source_id, { applicant: a, score: c.score, reasons: [...c.reasons, { field: 'link', kind: 'differs', code: 'rival', a: '', b: '', weight: 0, text: 'הטופס שויך לבד למועמד אחר לפי שם וישיבה בלבד, ועכשיו יש מועמד נוסף שמתאים לו' }] });
      }
    });
    return { linked };
  }

  // ----- מיזוג וביטול מיזוג -----
  const MERGE_SIMPLE = ['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherEmail', 'motherEmail', 'fatherPhone', 'motherPhone', 'city', 'country', 'yeshiva', 'yeshivaId', 'photoFile', 'track', 'assignedTo'];
  const MERGE_GROUPS = {
    grade: ['grade', 'gradeNote', 'gradedBy', 'gradedAt', 'gradeHint'], decision: ['decision', 'decisionNote', 'decidedBy', 'decidedAt'],
    officeAcceptedAt: ['officeAcceptedAt', 'officeAcceptedBy'], unionReportedAt: ['unionReportedAt', 'unionReportedBy'], arrivedAt: ['arrivedAt', 'arrivedBy'],
    assemblyAt: ['assemblyAt', 'assemblyBy', 'assemblyPhone'], introFile: ['introFile'], studentId: ['studentId', 'handedAt', 'handedBy'],
  };
  async function mergeTx(q, me, keepId, mergeId, fields = {}) {
    if (keepId === mergeId) throw fail(400, 'אי אפשר למזג תיק עם עצמו');
    const rows = (await q.query('SELECT * FROM adm_applicants WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[keepId, mergeId]])).rows.map(applicantOut);
    const K = rows.find(r => r.id === keepId), M = rows.find(r => r.id === mergeId);
    if (!K || !M) throw fail(404, 'המועמד לא נמצא');
    if (K.mergedInto || M.mergedInto) throw fail(409, 'אחד התיקים כבר מוזג לתיק אחר');
    if (K.season !== M.season) throw fail(409, 'שני התיקים שייכים למחזורים שונים');
    if (K.studentId && M.studentId && K.studentId !== M.studentId) throw fail(409, 'שני התיקים כבר נפתחו כשני תלמידים שונים במסד התלמידים. קודם מטפלים שם.');
    const changes = {};
    const set = (key, to) => { if (JSON.stringify(K[key] ?? null) !== JSON.stringify(to ?? null)) changes[key] = { from: K[key] ?? null, to: to ?? null }; };
    for (const key of MERGE_SIMPLE) if (!empty(M[key]) && (empty(K[key]) || fields[key] === 'merge')) set(key, M[key]);
    for (const [lead, group] of Object.entries(MERGE_GROUPS)) if (!empty(M[lead]) && (empty(K[lead]) || fields[lead] === 'merge')) for (const key of group) set(key, M[key]);
    if (M.hold && !K.hold) { set('hold', true); set('holdNote', M.holdNote); }
    if (!empty(M.note) && M.note !== K.note) set('note', empty(K.note) ? M.note : `${K.note}\n${M.note}`);
    const early = [K.waitingSince, M.waitingSince].filter(Boolean).map(d => new Date(d)).sort((x, y) => x - y)[0] ?? null;
    if (early && String(early) !== String(K.waitingSince ? new Date(K.waitingSince) : null)) set('waitingSince', early);
    for (const key of ['lastInAt', 'lastOutAt']) { const late = [K[key], M[key]].filter(Boolean).map(d => new Date(d)).sort((x, y) => y - x)[0] ?? null; if (late && String(late) !== String(K[key] ? new Date(K[key]) : null)) set(key, late); }
    const added = {};
    for (const key of ['phones', 'emails', 'tags']) { const extra = (M[key] ?? []).filter(v => !(K[key] ?? []).includes(v)); if (extra.length) { added[key] = extra; set(key, [...(K[key] ?? []), ...extra]); } }
    for (const key of ['conditions', 'requests']) { const have = new Set((K[key] ?? []).map(x => x.id)); const extra = (M[key] ?? []).filter(x => !have.has(x.id)); if (extra.length) { added[key] = extra.map(x => x.id); set(key, [...(K[key] ?? []), ...extra]); } }
    const details = { ...(M.details ?? {}), ...(K.details ?? {}) };
    if (JSON.stringify(details) !== JSON.stringify(K.details ?? {})) set('details', details);

    const cols = Object.keys(changes);
    if (cols.length) {
      const vals = [keepId];
      const sql = cols.map(key => { const v = changes[key].to; vals.push(['conditions', 'requests', 'details'].includes(key) ? JSON.stringify(v) : v); return `${columnOf(key)} = $${vals.length}`; });
      await q.query(`UPDATE adm_applicants SET ${sql.join(', ')}, updated_at = now() WHERE id = $1`, vals);
    }
    const move = async table => (await q.query(`UPDATE ${table} SET applicant_id = $1 WHERE applicant_id = $2 RETURNING id`, [keepId, mergeId])).rows.map(r => (typeof r.id === 'string' && /^\d+$/.test(r.id) ? Number(r.id) : r.id));
    const moved = { submissions: await move('adm_submissions'), office: await move('adm_office_records'), files: await move('adm_files'), messages: await move('adm_messages'), events: await move('adm_events') };
    // הצעות: הזוג עצמו נסגר כ"אותו תלמיד"; הצעות שהצביעו על התיק שמוזג עוברות לתיק שנשאר
    await q.query(`UPDATE adm_suggestions SET status = 'confirmed', decided_by = $3, decided_at = now() WHERE kind = 'duplicate' AND ((source_id = $1 AND applicant_id = $2) OR (source_id = $2 AND applicant_id = $1))`, [keepId, mergeId, me?.id ?? 'auto']);
    await q.query(`UPDATE adm_suggestions g SET applicant_id = $1 WHERE applicant_id = $2 AND NOT (kind = 'duplicate' AND source_id = $1)
      AND NOT EXISTS (SELECT 1 FROM adm_suggestions x WHERE x.kind = g.kind AND x.source_id = g.source_id AND x.applicant_id = $1)`, [keepId, mergeId]);
    await q.query(`UPDATE adm_suggestions g SET source_id = $1 WHERE kind = 'duplicate' AND source_id = $2 AND applicant_id <> $1
      AND NOT EXISTS (SELECT 1 FROM adm_suggestions x WHERE x.kind = 'duplicate' AND x.source_id = $1 AND x.applicant_id = g.applicant_id)`, [keepId, mergeId]);
    await q.query(`DELETE FROM adm_suggestions WHERE status = 'open' AND (applicant_id = $1 OR (kind = 'duplicate' AND source_id = $1))`, [mergeId]);
    moved.invites = (await q.query(`UPDATE adm_invites SET applicant_ids = array_replace(applicant_ids, $2, $1) WHERE $2 = ANY(applicant_ids) AND NOT ($1 = ANY(applicant_ids)) RETURNING id`, [keepId, mergeId])).rows.map(r => r.id);
    await q.query('UPDATE adm_applicants SET merged_into = $1, updated_at = now() WHERE id = $2', [keepId, mergeId]);
    const who = { actor: me ? 'staff' : 'system', userId: me?.id ?? null };
    await logEvent(q, keepId, 'applicant.merged', { mergedId: mergeId, mergedNo: M.no, mergedName: applicantName(M), changes, added, moved }, who);
    await logEvent(q, mergeId, 'applicant.merged-into', { keepId, keepNo: K.no, keepName: applicantName(K) }, who);
    if (me) await admAudit(q, me, 'merge', keepId, { mergedId: mergeId, mergedNo: M.no, changed: cols, moved: Object.fromEntries(Object.entries(moved).map(([k, v]) => [k, v.length])) }, { keep: brief(K), merged: brief(M) });
    return { keepId, mergeId, touched: [keepId], changed: cols };
  }
  async function unmergeTx(q, me, mergedId) {
    const M = await loadApplicant(q, mergedId);
    if (!M) throw fail(404, 'המועמד לא נמצא');
    if (!M.mergedInto) throw fail(409, 'התיק הזה אינו ממוזג לתיק אחר');
    const keepId = M.mergedInto;
    const K = applicantOut((await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [keepId])).rows[0]);
    if (!K) throw fail(404, 'התיק שאליו מוזג לא נמצא');
    const ev = (await q.query(`SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'applicant.merged' AND data->>'mergedId' = $2 ORDER BY id DESC LIMIT 1`, [keepId, mergedId])).rows[0];
    if (!ev) throw fail(409, 'לא נמצא רישום של המיזוג, ולכן אי אפשר לבטל אותו לבד');
    const { changes = {}, added = {}, moved = {} } = ev.data ?? {};
    const sets = [], vals = [keepId], restored = [];
    const put = (key, v) => { vals.push(['conditions', 'requests', 'details'].includes(key) ? JSON.stringify(v) : v); sets.push(`${columnOf(key)} = $${vals.length}`); restored.push(key); };
    for (const [key, c] of Object.entries(changes)) {
      if (!columnOf(key)) continue;
      if (['phones', 'emails', 'tags'].includes(key)) { const gone = new Set(added[key] ?? []); put(key, (K[key] ?? []).filter(v => !gone.has(v))); }
      else if (['conditions', 'requests'].includes(key)) { const gone = new Set(added[key] ?? []); put(key, (K[key] ?? []).filter(x => !gone.has(x.id))); }
      else if (key === 'details') continue;
      else {
        const cur = K[key] instanceof Date ? K[key].toISOString() : K[key], to = c.to != null && /At$|Since$/.test(key) ? new Date(c.to).toISOString() : c.to;
        if (JSON.stringify(cur ?? null) === JSON.stringify(to ?? null)) put(key, c.from);       // רק מה שלא השתנה מאז המיזוג חוזר לקדמותו
      }
    }
    if (sets.length) await q.query(`UPDATE adm_applicants SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
    const back = async (table, ids, cast = '') => { if (ids?.length) await q.query(`UPDATE ${table} SET applicant_id = $1 WHERE applicant_id = $2 AND id${cast} = ANY($3)`, [mergedId, keepId, ids.map(String)]); };
    await back('adm_submissions', moved.submissions); await back('adm_office_records', moved.office); await back('adm_files', moved.files);
    await back('adm_messages', moved.messages, '::text'); await back('adm_events', moved.events, '::text');
    if (moved.invites?.length) await q.query('UPDATE adm_invites SET applicant_ids = array_replace(applicant_ids, $1, $2) WHERE id = ANY($3)', [keepId, mergedId, moved.invites]);
    await q.query('UPDATE adm_applicants SET merged_into = NULL, updated_at = now() WHERE id = $1', [mergedId]);
    await q.query(`DELETE FROM adm_suggestions WHERE kind = 'duplicate' AND ((source_id = $1 AND applicant_id = $2) OR (source_id = $2 AND applicant_id = $1))`, [keepId, mergedId]);
    await markRejected(q, 'duplicate', mergedId, keepId, me?.id ?? 'auto');
    const who = { actor: me ? 'staff' : 'system', userId: me?.id ?? null };
    await logEvent(q, keepId, 'applicant.unmerged', { otherId: mergedId, otherNo: M.no, otherName: applicantName(M), restored }, who);
    await logEvent(q, mergedId, 'applicant.unmerged', { otherId: keepId, otherNo: K.no, otherName: applicantName(K) }, who);
    if (me) await admAudit(q, me, 'unmerge', keepId, { mergedId, restored });
    return { keepId, mergedId, touched: [keepId, mergedId] };
  }

  // ----- החלטות של מנהל -----
  const suggestionId = v => { const s = String(v ?? '').trim(); if (!/^\d{1,15}$/.test(s)) throw fail(400, 'חסר מזהה של הצעה'); return s; };
  const listOf = (body, one, many) => { const list = Array.isArray(body?.[many]) ? body[many] : body?.[one] != null ? [body[one]] : []; if (!list.length) throw fail(400, 'לא נבחרה הצעה'); if (list.length > 300) throw fail(400, 'יותר מדי הצעות בבת אחת'); return list; };
  async function afterLink(kind, out, me) {
    await settle(out.touched, me?.id);
    if (out.applicantId && kind === 'submission') await ctx.emit?.('submission.received', out.applicantId, { submissionId: out.sourceId, formKind: out.formKind });
    if (out.applicantId && kind === 'office') await ctx.emit?.('office.record', out.applicantId, { recordId: out.sourceId });
    if (kind === 'duplicate') await ctx.emit?.('applicant.merged', out.applicantId, { mergedId: out.mergeId });
  }
  async function confirmOne(me, rawId, opts = {}) {
    const id = suggestionId(rawId);
    const out = await db.tx(async q => {
      const s = (await q.query('SELECT * FROM adm_suggestions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw fail(404, 'ההצעה לא נמצאה');
      if (s.status !== 'open') throw fail(409, 'ההצעה הזאת כבר טופלה');
      if (s.kind === 'duplicate') {
        const pair = (await q.query('SELECT id, no FROM adm_applicants WHERE id = ANY($1)', [[s.source_id, s.applicant_id]])).rows;
        if (pair.length < 2) throw fail(404, 'המועמד לא נמצא');
        const keepId = [s.source_id, s.applicant_id].includes(opts.keepId) ? opts.keepId : pair.sort((x, y) => x.no - y.no)[0].id;     // ברירת המחדל: התיק הוותיק נשאר
        const mergeId = keepId === s.source_id ? s.applicant_id : s.source_id;
        const r = await mergeTx(q, me, keepId, mergeId, opts.fields && typeof opts.fields === 'object' ? opts.fields : {});
        return { kind: 'duplicate', applicantId: keepId, mergeId, touched: r.touched };
      }
      if (s.kind === 'submission') {
        const row = await submissionRow(q, s.source_id);
        if (!row || row.status !== 'submitted') throw fail(409, 'הטופס כבר לא ממתין לשיוך');
        const r = await attachSubmission(q, row, s.applicant_id, 'confirmed', { me, score: Number(s.score), reasons: (s.reasons ?? []).filter(x => x.code !== 'rival'), how: 'confirm' });
        let recommenderId = row.recommender_id ?? null;
        if (opts.addRecommender && row.form_kind === 'recommendation' && !recommenderId) recommenderId = await saveRecommenderTx(q, me, recommenderFrom(row), { from: row.id });
        return { kind: 'submission', sourceId: row.id, formKind: row.form_kind, applicantId: r.applicantId, touched: r.touched, recommenderId };
      }
      const row = await officeRow(q, s.source_id);
      if (!row) throw fail(409, 'הרשומה מהמשרד כבר לא קיימת');
      const r = await attachOffice(q, row, s.applicant_id, 'confirmed', { me, score: Number(s.score), reasons: s.reasons ?? [], how: 'confirm' });
      return { kind: 'office', sourceId: row.id, applicantId: r.applicantId, touched: r.touched };
    });
    await afterLink(out.kind, out, me);
    if (out.recommenderId && opts.addRecommender) await relinkWaiting();
    return { ok: true, kind: out.kind, applicantId: out.applicantId };
  }
  async function rejectOne(me, rawId) {
    const id = suggestionId(rawId);
    return db.tx(async q => {
      const s = (await q.query('SELECT * FROM adm_suggestions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw fail(404, 'ההצעה לא נמצאה');
      if (s.status !== 'open') throw fail(409, 'ההצעה הזאת כבר טופלה');
      await q.query(`UPDATE adm_suggestions SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1`, [id, me.id]);
      const who = { actor: 'staff', userId: me.id };
      if (s.kind === 'duplicate') {
        const pair = (await q.query('SELECT id, no, first_name, last_name FROM adm_applicants WHERE id = ANY($1)', [[s.source_id, s.applicant_id]])).rows.map(applicantOut);
        for (const x of pair) { const o = pair.find(y => y.id !== x.id); await logEvent(q, x.id, 'match.rejected', { kind: 'duplicate', otherId: o?.id, otherNo: o?.no, otherName: o ? applicantName(o) : '' }, who); }
      } else {
        const table = s.kind === 'office' ? 'adm_office_records' : 'adm_submissions';
        const open = (await q.query(`SELECT count(*)::int AS n FROM adm_suggestions WHERE kind = $1 AND source_id = $2 AND status = 'open'`, [s.kind, s.source_id])).rows[0].n;
        if (!open) await q.query(`UPDATE ${table} SET link_state = 'unmatched' WHERE id = $1 AND applicant_id IS NULL AND link_state = 'pending'`, [s.source_id]);
        await logEvent(q, s.applicant_id, 'match.rejected', { kind: s.kind, sourceId: s.source_id }, who);
      }
      return { ok: true, kind: s.kind };
    });
  }
  /** טפסים ורשומות שממתינים: בדיקה מחדש של כולם (אחרי שינוי ברשימת הממליצים או בספי ההתאמה) */
  async function relinkWaiting({ season = null } = {}) {
    const s = season ?? (await settingsOf()).season;
    let linked = 0, checked = 0;
    for (const w of (await db.query(`SELECT s.id, f.kind AS form_kind FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.status = 'submitted' AND s.applicant_id IS NULL AND s.season = $1 ORDER BY s.submitted_at`, [s])).rows) {
      checked++;
      const r = await linkSubmission(w.id);
      if (r.applicantId) { linked++; await ctx.emit?.('submission.received', r.applicantId, { submissionId: w.id, formKind: w.form_kind, late: true }); }
    }
    for (const w of (await db.query('SELECT id FROM adm_office_records WHERE applicant_id IS NULL AND season = $1', [s])).rows) {
      checked++;
      const r = await linkOffice(w.id);
      if (r.applicantId) { linked++; await ctx.emit?.('office.record', r.applicantId, { recordId: w.id, late: true }); }
    }
    return { checked, linked };
  }

  // ----- תצוגה: התורים, המקורות שבתיק -----
  async function countsOf(applicantIds) {
    const out = new Map();
    if (!applicantIds.length) return out;
    for (const r of (await db.query(`SELECT s.applicant_id AS id, f.kind, count(*)::int AS n FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = ANY($1) AND s.status = 'submitted' GROUP BY 1, 2`, [applicantIds])).rows) {
      const c = out.get(r.id) ?? { questionnaires: 0, recommendations: 0, office: 0 };
      if (r.kind === 'applicant') c.questionnaires = r.n; else if (r.kind === 'recommendation') c.recommendations = r.n;
      out.set(r.id, c);
    }
    for (const r of (await db.query('SELECT applicant_id AS id, count(*)::int AS n FROM adm_office_records WHERE applicant_id = ANY($1) GROUP BY 1', [applicantIds])).rows) {
      const c = out.get(r.id) ?? { questionnaires: 0, recommendations: 0, office: 0 };
      c.office = r.n; out.set(r.id, c);
    }
    return out;
  }
  const withCounts = (a, counts) => ({ ...brief(a), counts: counts.get(a.id) ?? { questionnaires: 0, recommendations: 0, office: 0 } });
  const recordOf = ident => { const s = studentIdent(ident, { recommendation: true }); return { ...Object.fromEntries(STUDENT_KEYS.map(k => [k, s[k] ?? null])), firstNameEn: ident?.firstNameEn ?? null, lastNameEn: ident?.lastNameEn ?? null, phones: s.phones, emails: s.emails }; };
  const recommenderFrom = row => ({ name: text(row.ident?.recName, 120), role: text(row.ident?.recRole, 80), yeshiva: text(row.ident?.recYeshiva, 120), phones: uniq([row.ident?.recPhone, ...(row.contacts ?? []).filter(c => c.verifiedAt && c.kind === 'phone').map(c => c.value)]),
    emails: uniq([row.ident?.recEmail, ...(row.contacts ?? []).filter(c => c.verifiedAt && c.kind === 'email').map(c => c.value)]), trusted: true });
  async function counts({ season = null } = {}) {
    const s = season ?? (await settingsOf()).season;
    const r = (await db.query(`SELECT
      (SELECT count(*)::int FROM adm_submissions x WHERE x.status = 'submitted' AND x.season = $1 AND (x.applicant_id IS NULL
        OR EXISTS (SELECT 1 FROM adm_suggestions g WHERE g.kind = 'submission' AND g.source_id = x.id AND g.status = 'open'))) AS subs,
      (SELECT count(*)::int FROM adm_office_records o WHERE o.season = $1 AND o.applicant_id IS NULL) AS office,
      (SELECT count(*)::int FROM adm_suggestions g JOIN adm_applicants a ON a.id = g.applicant_id WHERE g.kind = 'duplicate' AND g.status = 'open' AND a.season = $1 AND a.merged_into IS NULL) AS dup`, [s])).rows[0];
    return { unmatchedRecommendations: r.subs, unmatchedOffice: r.office, duplicates: r.dup };
  }
  async function queue(kind, season) {
    const sugg = async (k, ids) => (ids.length ? (await db.query(`SELECT * FROM adm_suggestions WHERE kind = $1 AND status = 'open' AND source_id = ANY($2) ORDER BY score DESC, id`, [k, ids])).rows : []);
    const applicants = async ids => new Map((ids.length ? (await db.query(`${POOL_SQL} WHERE id = ANY($1)`, [ids])).rows : []).map(r => [r.id, applicantOut(r)]));
    if (kind === 'duplicates') {
      const rows = (await db.query(`SELECT g.* FROM adm_suggestions g JOIN adm_applicants a ON a.id = g.applicant_id JOIN adm_applicants b ON b.id = g.source_id
        WHERE g.kind = 'duplicate' AND g.status = 'open' AND a.season = $1 AND a.merged_into IS NULL AND b.merged_into IS NULL ORDER BY g.score DESC, g.id LIMIT 300`, [season])).rows;
      const ids = uniq(rows.flatMap(r => [r.source_id, r.applicant_id]));
      const [people, cnt] = [await applicants(ids), await countsOf(ids)];
      return rows.filter(r => people.has(r.source_id) && people.has(r.applicant_id)).map(r => ({ key: `duplicate:${r.id}`, kind: 'duplicate', suggestionId: Number(r.id), score: Number(r.score), reasons: withText(r.reasons), at: r.created_at,
        a: withCounts(people.get(r.source_id), cnt), b: withCounts(people.get(r.applicant_id), cnt) }));
    }
    if (kind === 'office') {
      const rows = (await db.query(`SELECT id, ident, state, link_state, first_seen_at FROM adm_office_records WHERE season = $1 AND applicant_id IS NULL ORDER BY first_seen_at, id LIMIT 500`, [season])).rows;
      const sg = await sugg('office', rows.map(r => r.id));
      const ids = uniq(sg.map(g => g.applicant_id));
      const [people, cnt] = [await applicants(ids), await countsOf(ids)];
      return rows.map(r => ({ key: `office:${r.id}`, kind: 'office', id: r.id, linkState: r.link_state, state: r.state ?? null, at: r.first_seen_at, record: recordOf(r.ident),
        candidates: sg.filter(g => g.source_id === r.id && people.has(g.applicant_id)).map(g => ({ suggestionId: Number(g.id), score: Number(g.score), reasons: withText(g.reasons), applicant: withCounts(people.get(g.applicant_id), cnt) })) }));
    }
    const rows = (await db.query(`SELECT s.id, s.ident, s.contacts, s.source, s.link_state, s.applicant_id, s.recommender_id, s.submitted_at, f.kind AS form_kind, f.title AS form_title, f.settings AS form_settings
      FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.status = 'submitted' AND s.season = $1
        AND (s.applicant_id IS NULL OR EXISTS (SELECT 1 FROM adm_suggestions g WHERE g.kind = 'submission' AND g.source_id = s.id AND g.status = 'open'))
      ORDER BY s.submitted_at NULLS LAST, s.id LIMIT 500`, [season])).rows;
    const sg = await sugg('submission', rows.map(r => r.id));
    const ids = uniq([...sg.map(g => g.applicant_id), ...rows.map(r => r.applicant_id)]);
    const [people, cnt] = [await applicants(ids), await countsOf(ids)];
    const recs = new Map((await db.query('SELECT * FROM adm_recommenders')).rows.map(r => [r.id, r]));
    return rows.map(r => {
      const rec = recs.get(r.recommender_id) ?? null;
      const recommender = r.form_kind !== 'recommendation' ? null : { id: rec?.id ?? null, name: rec?.name ?? r.ident?.recName ?? '', role: r.ident?.recRole ?? rec?.role ?? '', yeshiva: r.ident?.recYeshiva ?? rec?.yeshiva ?? '',
        phone: r.ident?.recPhone ?? null, email: r.ident?.recEmail ?? null, known: !!rec || r.source === 'invite', trusted: rec ? !!rec.trusted : r.source === 'invite' || r.source === 'staff',
        verified: (r.contacts ?? []).some(c => c.verifiedAt) };
      return { key: `submission:${r.id}`, kind: 'submission', id: r.id, formKind: r.form_kind, formTitle: r.form_title, source: r.source, linkState: r.link_state, at: r.submitted_at, record: recordOf(r.ident), recommender,
        linkedTo: r.applicant_id && people.has(r.applicant_id) ? withCounts(people.get(r.applicant_id), cnt) : null,
        candidates: sg.filter(g => g.source_id === r.id && people.has(g.applicant_id)).map(g => ({ suggestionId: Number(g.id), score: Number(g.score), reasons: withText(g.reasons), applicant: withCounts(people.get(g.applicant_id), cnt) })) };
    });
  }
  async function sources(applicantId) {
    const a = await loadApplicant(db, applicantId);
    if (!a) throw fail(404, 'המועמד לא נמצא');
    const subs = (await db.query(`SELECT s.id, s.form_id, s.status, s.source, s.link_state, s.submitted_at, s.ident, s.recommender_id, f.kind AS form_kind, f.title AS form_title FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id
      WHERE s.applicant_id = $1 AND s.status = 'submitted' ORDER BY s.submitted_at NULLS LAST, s.id`, [a.id])).rows;
    const office = (await db.query('SELECT id, state, link_state, first_seen_at, ident FROM adm_office_records WHERE applicant_id = $1 ORDER BY first_seen_at', [a.id])).rows;
    const links = (await db.query(`SELECT * FROM adm_suggestions WHERE applicant_id = $1 OR (kind = 'duplicate' AND source_id = $1)`, [a.id])).rows;
    const merged = (await db.query(`SELECT a.id, a.no, a.first_name, a.last_name, e.at, e.user_id FROM adm_applicants a LEFT JOIN LATERAL (SELECT at, user_id FROM adm_events WHERE applicant_id = a.id AND kind = 'applicant.merged-into' ORDER BY id DESC LIMIT 1) e ON true
      WHERE a.merged_into = $1 ORDER BY a.no`, [a.id])).rows;
    const dupRows = links.filter(g => g.kind === 'duplicate' && g.status === 'open');
    const others = uniq([...dupRows.map(g => (g.source_id === a.id ? g.applicant_id : g.source_id)), a.mergedInto]);
    const people = new Map((others.length ? (await db.query(`${POOL_SQL} WHERE id = ANY($1)`, [others])).rows : []).map(r => [r.id, applicantOut(r)]));
    const cnt = await countsOf(others);
    const userIds = uniq([...links.map(g => g.decided_by), ...merged.map(m => m.user_id)].filter(v => v && v !== 'auto'));
    const names = new Map((userIds.length ? (await db.query('SELECT id, display_name FROM users WHERE id = ANY($1)', [userIds])).rows : []).map(u => [u.id, u.display_name]));
    const recs = new Map((await db.query('SELECT id, name, trusted FROM adm_recommenders')).rows.map(r => [r.id, r]));
    const how = (kind, id, row) => {
      const g = links.find(x => x.kind === kind && x.source_id === id && x.applicant_id === a.id && x.status === 'confirmed');
      if (g) return { by: g.decided_by === 'auto' ? 'auto' : 'staff', byName: g.decided_by === 'auto' ? null : names.get(g.decided_by) ?? null, at: g.decided_at, score: Number(g.score), reasons: g.reasons ?? [],
        nameOnly: g.decided_by === 'auto' && !(g.reasons ?? []).some(r => r.kind === 'equal' && ['birthDate', 'phone', 'email', 'parentPhone', 'parentEmail'].includes(r.field)) };
      return { by: row.source === 'invite' ? 'invite' : row.source === 'staff' ? 'typed' : kind === 'submission' && row.form_kind === 'applicant' ? 'opened' : 'given', byName: null, at: row.submitted_at ?? row.first_seen_at ?? null, score: null, reasons: [], nameOnly: false };
    };
    return {
      applicant: { id: a.id, no: a.no, mergedInto: a.mergedInto ? (people.has(a.mergedInto) ? brief(people.get(a.mergedInto)) : { id: a.mergedInto }) : null },
      submissions: subs.map(s => ({ id: s.id, formId: s.form_id, formKind: s.form_kind, formTitle: s.form_title, source: s.source, linkState: s.link_state, submittedAt: s.submitted_at, how: how('submission', s.id, s),
        name: [s.ident?.lastName, s.ident?.firstName].filter(Boolean).join(' '), recommender: s.form_kind === 'recommendation' ? { name: recs.get(s.recommender_id)?.name ?? s.ident?.recName ?? '', known: recs.has(s.recommender_id) || s.source === 'invite' } : null })),
      office: office.map(o => ({ id: o.id, state: o.state ?? null, linkState: o.link_state, at: o.first_seen_at, how: how('office', o.id, o), name: [o.ident?.lastName ?? o.ident?.lastNameEn, o.ident?.firstName ?? o.ident?.firstNameEn].filter(Boolean).join(' ') })),
      duplicates: dupRows.filter(g => people.has(g.source_id === a.id ? g.applicant_id : g.source_id)).map(g => ({ suggestionId: Number(g.id), score: Number(g.score), reasons: g.reasons ?? [], other: withCounts(people.get(g.source_id === a.id ? g.applicant_id : g.source_id), cnt) })),
      waiting: links.filter(g => g.kind !== 'duplicate' && g.status === 'open' && g.applicant_id === a.id).map(g => ({ suggestionId: Number(g.id), kind: g.kind, sourceId: g.source_id, score: Number(g.score), reasons: g.reasons ?? [] })),
      merged: merged.map(m => ({ id: m.id, no: m.no, name: applicantName(applicantOut(m)), at: m.at, byName: names.get(m.user_id) ?? null })),
    };
  }

  // ----- ממליצים והזמנות -----
  function cleanRecommender(body) {
    const name = text(body?.name, 120);
    if (!name) throw fail(400, 'חסר שם הממליץ');
    const phones = [], emails = [];
    for (const raw of Array.isArray(body?.phones) ? body.phones : String(body?.phones ?? '').split(/[,;\n]+/)) { const v = text(raw, 40); if (!v) continue; const p = intlPhone(v); if (!p) throw fail(400, `מספר הטלפון לא תקין: ${v}`); if (!phones.includes(p)) phones.push(p); }
    for (const raw of Array.isArray(body?.emails) ? body.emails : String(body?.emails ?? '').split(/[,;\s]+/)) { const v = cleanText(raw).toLowerCase().slice(0, 254); if (!v) continue; if (!validEmail(v)) throw fail(400, `כתובת המייל לא תקינה: ${v}`); if (!emails.includes(v)) emails.push(v); }
    if (phones.length > 6 || emails.length > 6) throw fail(400, 'אפשר עד שישה טלפונים ושש כתובות לממליץ');
    return { name, role: text(body?.role, 80) || null, yeshiva: text(body?.yeshiva, 120) || null, phones, emails, trusted: body?.trusted !== false, note: text(body?.note, 1000) || null };
  }
  async function saveRecommenderTx(q, me, input, { id = null, from = null } = {}) {
    const r = cleanRecommender(input);
    if (id) {
      const before = (await q.query('SELECT * FROM adm_recommenders WHERE id = $1', [id])).rows[0];
      if (!before) throw fail(404, 'הממליץ לא נמצא');
      await q.query('UPDATE adm_recommenders SET name = $2, role = $3, yeshiva = $4, phones = $5, emails = $6, trusted = $7, note = $8, updated_at = now() WHERE id = $1', [id, r.name, r.role, r.yeshiva, r.phones, r.emails, r.trusted, r.note]);
      await admAudit(q, me, 'recommender.save', id, r, recommenderOut(before));
      return id;
    }
    const newIdValue = `rec-${newId(8)}`;
    await q.query('INSERT INTO adm_recommenders (id, name, role, yeshiva, phones, emails, trusted, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [newIdValue, r.name, r.role, r.yeshiva, r.phones, r.emails, r.trusted, r.note, me?.id ?? null]);
    await admAudit(q, me, 'recommender.save', newIdValue, { ...r, from });
    return newIdValue;
  }
  const inviteState = (i, now) => (i.revoked_at ? 'revoked' : new Date(i.expires_at) <= now ? 'expired' : 'open');
  function inviteText(rec, people, url) {
    const names = people.map(a => applicantName(a));
    const who = names.length === 1 ? `התלמיד ${names[0]}` : `${names.length} תלמידים`;
    const sms = `שלום ${rec.name}, הנהלת הקבוצה בישיבה המרכזית 770 מבקשת את המלצתך על ${who} שנרשמו לשנת הקבוצה. קישור אישי למילוי (בתוקף ${INVITE_DAYS} יום): ${url}`;
    const body = [`שלום ${rec.name},`, '', `הנהלת הקבוצה בישיבה המרכזית תומכי תמימים ליובאוויטש 770 מבקשת את המלצתך על ${names.length === 1 ? 'התלמיד הבא' : 'התלמידים הבאים'}, שנרשמו לשנת הקבוצה:`,
      ...names.map(n => `· ${n}`), '', 'הקישור האישי למילוי ההמלצות (אין צורך להקליד שוב את הפרטים שלך, ואפשר למלא בכמה פעמים):', url, '', `הקישור בתוקף ${INVITE_DAYS} יום, ומיועד רק לך.`, '', 'בתודה ובברכה,', 'הנהלת הקבוצה'].join('\n');
    return { sms, subject: 'בקשה להמלצה על תלמידים לשנת הקבוצה', body };
  }
  /** שליחה לממליץ (שאינו מועמד): הזמנה אינה התכתבות של מועמד, ולכן יוצאת ישירות בערוצי השליחה (ולא דרך תיבת ההנהלה, שאליה
   *  מיועדת התכתבות התלמידים). וואטסאפ עובר דרך חלק התכתובת (ctx.messages.sendTo) כשאין ערוץ ישיר. */
  async function deliver(me, channel, address, msg) {
    const body = channel === 'email' ? msg.body : msg.sms;
    if (channel === 'email' && ctx.transports?.email) { await ctx.transports.email(address, msg.subject, body); return; }
    if (channel === 'sms' && ctx.transports?.sms) { await ctx.transports.sms(address, body); return; }
    if (typeof ctx.messages?.sendTo === 'function') {
      const r = await ctx.messages.sendTo(address, { subject: msg.subject, body, channel }, { me });
      if (r && r.ok === false) throw fail(409, r.error || 'השליחה נכשלה');
      return;
    }
    throw fail(409, 'הערוץ הזה לא זמין לשליחת הזמנה. אפשר להעתיק את הקישור ולשלוח אותו בעצמך.');
  }
  async function newInviteLink(q, me, invite, sendTo = null) {
    const token = newId(24);
    await q.query(`INSERT INTO adm_links (token_hash, purpose, invite_id, contact_kind, contact_value, created_by, expires_at) VALUES ($1, 'invite', $2, $3, $4, $5, $6)`,
      [sha256(token), invite.id, sendTo?.kind ?? null, sendTo?.value ?? null, me?.id ?? null, invite.expires_at]);
    return `${ctx.publicBase?.() ?? ''}/c?t=${token}`;
  }
  function sendTarget(rec, send) {
    if (!send || !send.channel) return null;
    const channel = String(send.channel);
    if (!['sms', 'whatsapp', 'email'].includes(channel)) throw fail(400, 'ערוץ השליחה לא מוכר');
    const address = channel === 'email' ? (rec.emails ?? []).find(e => !send.address || e === send.address) : (rec.phones ?? []).find(p => !send.address || p === send.address);
    if (!address) throw fail(400, channel === 'email' ? 'לממליץ הזה אין כתובת מייל ברשימה' : 'לממליץ הזה אין מספר טלפון ברשימה');
    return { channel, address, kind: channel === 'email' ? 'email' : 'phone', value: address };
  }
  /** מועמדים שאין להם המלצה, לפי ישיבה, עם הממליץ המתאים מהרשימה */
  async function invitePlan(season) {
    const rows = (await db.query(`${POOL_SQL} a WHERE a.season = $1 AND a.merged_into IS NULL AND (a.decision IS NULL OR a.decision NOT IN ('rejected', 'withdrawn'))
      AND NOT EXISTS (SELECT 1 FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = a.id AND s.status = 'submitted' AND f.kind = 'recommendation') ORDER BY a.no`, [season])).rows.map(applicantOut);
    const now = nowDate();
    const invites = (await db.query(`SELECT i.id, i.applicant_ids, i.recommender_id, i.expires_at, i.revoked_at, r.name FROM adm_invites i LEFT JOIN adm_recommenders r ON r.id = i.recommender_id WHERE i.season = $1`, [season])).rows.filter(i => inviteState(i, now) === 'open');
    const recs = (await db.query('SELECT * FROM adm_recommenders ORDER BY trusted DESC, name')).rows.map(recommenderOut);
    const groups = [];
    for (const a of rows) {
      const name = cleanText(a.yeshiva);
      let g = name ? groups.find(x => x.yeshiva && yeshivaRel(x.yeshiva, name) === 'equal') : groups.find(x => !x.yeshiva);
      if (!g) { g = { yeshiva: name, spellings: new Map(), applicants: [] }; groups.push(g); }
      if (name) g.spellings.set(name, (g.spellings.get(name) ?? 0) + 1);
      const inv = invites.find(i => (i.applicant_ids ?? []).includes(a.id));
      g.applicants.push({ id: a.id, no: a.no, name: applicantName(a), stage: a.stage, invited: inv ? { id: inv.id, recommender: inv.name ?? '' } : null });
    }
    return groups.map(g => {
      const title = [...g.spellings.entries()].sort((x, y) => y[1] - x[1] || x[0].length - y[0].length)[0]?.[0] ?? '';
      return { key: yeshivaKey(title) || '-', yeshiva: title, spellings: [...g.spellings.keys()], applicants: g.applicants,
        recommenders: title ? recs.filter(r => r.yeshiva && yeshivaRel(r.yeshiva, title) === 'equal').map(r => ({ id: r.id, name: r.name, role: r.role, phones: r.phones, emails: r.emails, trusted: r.trusted })) : [] };
    }).sort((x, y) => y.applicants.length - x.applicants.length);
  }

  // ----- ייבוא -----
  function sweepImports() { const old = Date.now() - IMPORT_TTL; for (const [k, v] of IMPORTS) if (v.at < old) IMPORTS.delete(k); for (const [k, v] of JOBS) if ((v.finishedAt ?? v.startedAt) < old - IMPORT_TTL) JOBS.delete(k); }
  async function readTable(body) {
    let raw, name = text(body?.name, 120) || 'קובץ';
    if (body?.sheetUrl) {
      const google = importDeps.google ?? (ctx.demo ? demoGoogle() : googleAccess());
      try { const sheet = await google.readSheet(String(body.sheetUrl).slice(0, 600)); raw = sheet.rows; name = sheet.title ?? name; }
      catch (error) { if (error.status) throw error; throw fail(400, error.code === 'BAD_LINK' || error.code === 'NO_ACCESS' ? error.message : 'לא הצלחנו לקרוא את הגיליון. אפשר להוריד אותו כקובץ Excel ולהעלות כאן.'); }
    } else {
      const m = /^data:([a-z0-9.+/-]*);base64,([A-Za-z0-9+/=]+)$/i.exec(String(body?.dataUrl ?? ''));
      if (!m) throw fail(400, 'לא התקבל קובץ. בוחרים קובץ Excel (xlsx) או CSV.');
      if (m[2].length > 16_000_000) throw fail(413, 'הקובץ גדול מדי (עד 12MB)');
      const bytes = Buffer.from(m[2], 'base64');
      try { raw = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B ? readXlsx(bytes).rows : readCsv(bytes).rows; }
      catch { throw fail(400, 'לא הצלחנו לקרוא את הקובץ. מתאים קובץ Excel (xlsx) או CSV.'); }
    }
    const table = toTable(raw ?? []);
    if (!table.headers.length || !table.rows.length) throw fail(400, 'לא נמצאו שורות בקובץ (השורה הראשונה צריכה להיות כותרות)');
    return { ...table, name };
  }
  function cleanMapping(input, targets, width) {
    const keys = new Set(targets.map(t => t.key));
    const out = {}, used = new Set();
    for (const [col, key] of Object.entries(input && typeof input === 'object' ? input : {})) {
      const n = Number(col);
      if (!Number.isInteger(n) || n < 0 || n >= width || !key) continue;
      if (!keys.has(key)) throw fail(400, 'במיפוי יש שאלה שאינה בטופס');
      if (used.has(key)) throw fail(400, `שתי עמודות מופו לאותה שאלה: ${targets.find(t => t.key === key)?.label ?? key}`);
      used.add(key); out[n] = key;
    }
    return out;
  }
  async function importContext(body) {
    const form = await formById(db, idOf(body?.formId, 'טופס'));
    if (!form) throw fail(404, 'הטופס לא נמצא');
    if (!form.version || !form.published) throw fail(409, 'הטופס עוד לא פורסם. מפרסמים אותו בלשונית "טפסים", ואז מייבאים.');
    return { form, def: form.published, targets: importTargets(form.published) };
  }
  function previewRows(def, mapping, table, dateOrder, limit = 8) {
    const labels = new Map(importTargets(def).map(t => [t.key, t.label]));
    return table.rows.slice(0, limit).map((cells, i) => {
      const c = convertImportRow(def, mapping, cells, { dateOrder });
      return { line: table.lines[i], time: c.time, warnings: c.warnings, values: Object.entries(mapping).map(([col, key]) => ({ key, label: labels.get(key) ?? key, raw: cells[Number(col)] ?? '' })) };
    });
  }
  async function runImport(job, { table, form, def, mapping, season, dateOrder, me, announce }) {
    const labels = new Map(inputItems(def).map(i => [i.id, i.role]));
    for (const [i, cells] of table.rows.entries()) {
      if (job.stop) break;
      const line = table.lines[i];
      try {
        const c = convertImportRow(def, mapping, cells, { dateOrder });
        const named = Object.keys(c.answers).some(id => ['firstName', 'lastName'].includes(labels.get(id)));
        if (!named) { job.skipped++; job.rows.push({ line, result: 'skipped', why: 'אין שם בשורה' }); continue; }
        const made = await db.tx(async q => {
          const row = await createSubmission(q, { form, season, source: 'import', db: q });
          const stored = await storeAnswers(q, cipher, row, def, c.answers, { partial: true });
          const same = (await q.query(`SELECT id FROM adm_submissions WHERE form_id = $1 AND season = $2 AND source = 'import' AND status = 'submitted' AND id <> $3 AND answers = (SELECT answers FROM adm_submissions WHERE id = $3) LIMIT 1`, [form.id, season, row.id])).rows[0];
          if (same) { await q.query('DELETE FROM adm_submissions WHERE id = $1', [row.id]); return { duplicate: same.id }; }
          const at = c.time ?? nowDate();
          await q.query(`UPDATE adm_submissions SET status = 'submitted', submitted_at = $2, created_at = $2 WHERE id = $1`, [row.id, at]);
          return { id: row.id, errors: Object.keys(stored.errors ?? {}).length };
        });
        if (made.duplicate) { job.duplicates++; job.rows.push({ line, result: 'duplicate' }); continue; }
        const r = await linkSubmission(made.id, { userId: me.id });
        if (r.applicantId) await ctx.emit?.(announce ? 'submission.received' : 'submission.imported', r.applicantId, { submissionId: made.id, formKind: form.kind, source: 'import' });
        job.created++;
        job.states[r.state] = (job.states[r.state] ?? 0) + 1;
        job.warnings += c.warnings.length;
        job.rows.push({ line, result: r.state, submissionId: made.id, applicantId: r.applicantId, warnings: c.warnings.map(w => `${w.label}: ${w.why}`) });
      } catch (error) {
        job.failed++;
        job.rows.push({ line, result: 'failed', why: error.status && error.status < 500 ? error.message : 'תקלה בשמירת השורה' });
        if (!error.status || error.status >= 500) console.error('admissions import row', line, error);
      }
      job.done++;
    }
    job.finishedAt = Date.now();
    job.state = job.stop ? 'stopped' : 'done';
  }
  const jobOut = job => ({ id: job.id, state: job.state, total: job.total, done: job.done, created: job.created, skipped: job.skipped, duplicates: job.duplicates, failed: job.failed, warnings: job.warnings, states: job.states,
    rows: job.rows.filter(r => r.result !== 'auto' && r.result !== 'new' && r.result !== 'confirmed' || r.warnings?.length).slice(0, 400) });

  // ===== הנתיבים =====
  const seasonOf = async url => { const s = text(url?.searchParams.get('season'), 12); if (s && !/^[\w-]{1,12}$/.test(s)) throw fail(400, 'מחזור לא תקין'); return s || (await settingsOf()).season; };
  const routes = {
    // שלושת התורים: טפסים בלי שיוך (המלצות בעיקר), רשומות מהמשרד בלי מועמד, וחשד לכפילות
    'GET /api/admissions/match/queue': async ({ me, url }) => {
      needAdm(me, 'manage');
      const kind = text(url.searchParams.get('kind'), 20) || 'submissions';
      if (!['submissions', 'office', 'duplicates'].includes(kind)) throw fail(400, 'תור לא מוכר');
      const season = await seasonOf(url);
      const c = await counts({ season });
      return { kind, season, counts: { submissions: c.unmatchedRecommendations, office: c.unmatchedOffice, duplicates: c.duplicates }, items: await queue(kind, season), thresholds: { auto: (await settingsOf()).matchAuto, suggest: (await settingsOf()).matchSuggest } };
    },
    // כל מה שמשויך לתיק, ואיך שויך
    'GET /api/admissions/match/sources': async ({ me, url }) => {
      needAdm(me, 'view');
      return { ...(await sources(idOf(url.searchParams.get('applicant'), 'מועמד'))), canManage: admCan(me, 'manage') };
    },
    // חיפוש מועמד לשיוך ידני (שם בסבלנות לשגיאות, טלפון, מייל, מספר פנייה), עם הציון מול הרשומה שמשייכים
    'GET /api/admissions/match/search': async ({ me, url }) => {
      needAdm(me, 'manage');
      const term = cleanText(url.searchParams.get('q')).slice(0, 80);
      if (term.length < 2) throw fail(400, 'כותבים לפחות שתי אותיות לחיפוש');
      const pool = await loadPool(db, await seasonOf(url));
      const hits = new Map();
      const digits = term.replace(/\D/g, '');
      if (/^\d{3,6}$/.test(term)) for (const a of pool) if (String(a.no) === term) hits.set(a.id, 1);
      if (digits.length >= 6) { const k = phoneKey(digits) ?? digits; for (const a of pool) if ([a.phone, ...(a.phones ?? [])].some(p => (phoneKey(p) ?? '').includes(k.slice(-9)))) hits.set(a.id, 0.95); }
      if (term.includes('@') || /^[a-z0-9._-]{4,}$/i.test(term)) { const k = term.toLowerCase(); for (const a of pool) if ([a.email, ...(a.emails ?? [])].some(e => String(e ?? '').toLowerCase().includes(k))) hits.set(a.id, Math.max(hits.get(a.id) ?? 0, 0.9)); }
      for (const m of matchName(term, pool, { limit: 15, min: 0.45 })) hits.set(m.studentId, Math.max(hits.get(m.studentId) ?? 0, m.score));
      const kind = text(url.searchParams.get('kind'), 20), sourceId = text(url.searchParams.get('sourceId'), 120);
      let ident = null;
      if (kind && sourceId) ident = kind === 'office' ? (await officeRow(db, sourceId))?.ident : kind === 'duplicate' ? await loadApplicant(db, sourceId) : (await submissionRow(db, sourceId))?.ident;
      const ids = [...hits.keys()].filter(id => id !== sourceId);
      const cnt = await countsOf(ids);
      const rows = ids.map(id => { const a = pool.find(x => x.id === id); const s = ident ? score(ident, a) : null; return { applicant: withCounts(a, cnt), found: hits.get(id), score: s?.score ?? null, reasons: s?.reasons ?? [], summary: s?.summary ?? '' }; });
      return { rows: rows.sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || y.found - x.found).slice(0, 15) };
    },
    // השוואה של רשומה מול מועמד מסוים (לפני שיוך ידני או מיזוג)
    'GET /api/admissions/match/compare': async ({ me, url }) => {
      needAdm(me, 'manage');
      const kind = text(url.searchParams.get('kind'), 20);
      if (!['submission', 'office', 'duplicate'].includes(kind)) throw fail(400, 'חסר סוג הרשומה');
      const sourceId = idOf(url.searchParams.get('sourceId'), 'רשומה');
      const a = await loadApplicant(db, idOf(url.searchParams.get('applicant'), 'מועמד'));
      if (!a) throw fail(404, 'המועמד לא נמצא');
      const src = kind === 'office' ? await officeRow(db, sourceId) : kind === 'duplicate' ? await loadApplicant(db, sourceId) : await submissionRow(db, sourceId);
      if (!src) throw fail(404, 'הרשומה לא נמצאה');
      const ident = kind === 'duplicate' ? src : src.ident ?? {};
      const s = score(ident, a);
      const cnt = await countsOf(kind === 'duplicate' ? [a.id, src.id] : [a.id]);
      return { kind, record: kind === 'duplicate' ? withCounts(src, cnt) : recordOf(ident), applicant: withCounts(a, cnt), score: s.score, reasons: s.reasons, verdict: s.verdict, summary: s.summary };
    },
    'POST /api/admissions/match/confirm': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = listOf(body, 'suggestionId', 'suggestionIds');
      if (ids.length === 1) return confirmOne(me, ids[0], { keepId: body.keepId, fields: body.fields, addRecommender: !!body.addRecommender });
      const results = [];
      for (const id of ids) { try { results.push({ id, ...(await confirmOne(me, id)) }); } catch (error) { if (!error.status || error.status >= 500) throw error; results.push({ id, ok: false, error: error.message }); } }
      return { ok: true, results, confirmed: results.filter(r => r.ok).length };
    },
    'POST /api/admissions/match/reject': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = listOf(body, 'suggestionId', 'suggestionIds');
      if (ids.length === 1) return rejectOne(me, ids[0]);
      const results = [];
      for (const id of ids) { try { results.push({ id, ...(await rejectOne(me, id)) }); } catch (error) { if (!error.status || error.status >= 500) throw error; results.push({ id, ok: false, error: error.message }); } }
      return { ok: true, results, rejected: results.filter(r => r.ok).length };
    },
    // שיוך ידני: המנהל בחר מועמד בעצמו
    'POST /api/admissions/match/link': async ({ me, body }) => {
      needAdm(me, 'manage');
      const kind = body?.kind === 'office' ? 'office' : body?.kind === 'submission' ? 'submission' : null;
      if (!kind) throw fail(400, 'חסר סוג הרשומה');
      const sourceId = idOf(body.sourceId, 'רשומה'), applicantId = idOf(body.applicantId, 'מועמד');
      const out = await db.tx(async q => {
        const row = kind === 'office' ? await officeRow(q, sourceId) : await submissionRow(q, sourceId);
        if (!row) throw fail(404, kind === 'office' ? 'הרשומה מהמשרד לא נמצאה' : 'הטופס לא נמצא');
        if (kind === 'submission' && row.status !== 'submitted') throw fail(409, 'הטופס עוד לא נשלח');
        const a = await target(q, applicantId);
        if (row.applicant_id === a.id) throw fail(409, 'הרשומה כבר משויכת למועמד הזה');
        const s = score(row.ident ?? {}, a);
        const r = kind === 'office' ? await attachOffice(q, row, a.id, 'confirmed', { me, score: s.score, reasons: s.reasons, how: 'manual' }) : await attachSubmission(q, row, a.id, 'confirmed', { me, score: s.score, reasons: s.reasons, how: 'manual' });
        await admAudit(q, me, 'match.link', a.id, { kind, sourceId, score: s.score, movedFrom: row.applicant_id ?? null });
        return { kind, sourceId, formKind: row.form_kind, applicantId: r.applicantId, touched: r.touched, orphan: r.moved?.orphan ? r.moved.applicantId : null };
      });
      await afterLink(kind, out, me);
      return { ok: true, applicantId: out.applicantId, orphan: out.orphan };
    },
    // פתיחת תיק חדש מהמלצה או מרשומה של המשרד שאין לה מועמד
    'POST /api/admissions/match/create': async ({ me, body }) => {
      needAdm(me, 'manage');
      const kind = body?.kind === 'office' ? 'office' : body?.kind === 'submission' ? 'submission' : null;
      if (!kind) throw fail(400, 'חסר סוג הרשומה');
      const sourceId = idOf(body.sourceId, 'רשומה');
      const out = await db.tx(async q => {
        const row = kind === 'office' ? await officeRow(q, sourceId) : await submissionRow(q, sourceId);
        if (!row) throw fail(404, kind === 'office' ? 'הרשומה מהמשרד לא נמצאה' : 'הטופס לא נמצא');
        if (row.applicant_id) throw fail(409, 'הרשומה כבר משויכת למועמד');
        if (kind === 'submission' && row.status !== 'submitted') throw fail(409, 'הטופס עוד לא נשלח');
        const ident = studentIdent(row.ident, { recommendation: row.form_kind === 'recommendation' });
        if (kind === 'office') {                                   // רשומת משרד באנגלית בלבד: השם האנגלי משמש לפתיחת התיק
          if (empty(ident.firstName) && !empty(row.ident?.firstNameEn)) ident.firstName = row.ident.firstNameEn;
          if (empty(ident.lastName) && !empty(row.ident?.lastNameEn)) ident.lastName = row.ident.lastNameEn;
        }
        if (empty(ident.firstName) && empty(ident.lastName)) throw fail(409, 'אין ברשומה שם של תלמיד, ולכן אי אפשר לפתוח ממנה תיק');
        const a = await createApplicant(q, { season: row.season, ident, createdBy: me.id, source: kind === 'office' ? 'office' : row.form_kind === 'recommendation' ? 'recommendation' : 'submission', actor: 'staff' });
        const r = kind === 'office' ? await attachOffice(q, row, a.id, 'confirmed', { me, how: 'create' }) : await attachSubmission(q, { ...row, form_kind: row.form_kind }, a.id, 'confirmed', { me, how: 'create' });
        await admAudit(q, me, 'match.create', a.id, { kind, sourceId });
        return { kind, sourceId, formKind: row.form_kind, applicantId: r.applicantId, touched: r.touched };
      });
      await afterLink(kind, out, me);
      return { ok: true, applicantId: out.applicantId };
    },
    // פיצול: ניתוק של טופס או רשומה ששויכו בטעות
    'POST /api/admissions/match/unlink': async ({ me, body }) => {
      needAdm(me, 'manage');
      const kind = body?.kind === 'office' ? 'office' : body?.kind === 'submission' ? 'submission' : null;
      if (!kind) throw fail(400, 'חסר סוג הרשומה');
      const sourceId = idOf(body.sourceId, 'רשומה');
      const out = await db.tx(async q => {
        const row = kind === 'office' ? await officeRow(q, sourceId) : await submissionRow(q, sourceId);
        if (!row) throw fail(404, kind === 'office' ? 'הרשומה מהמשרד לא נמצאה' : 'הטופס לא נמצא');
        if (!row.applicant_id) throw fail(409, 'הרשומה אינה משויכת למועמד');
        const r = kind === 'office' ? await detachOffice(q, row, { me }) : await detachSubmission(q, row, { me });
        await admAudit(q, me, 'match.unlink', r.applicantId, { kind, sourceId });
        return r;
      });
      if (out.applicantId) { await settle([out.applicantId], me.id); await ctx.emit?.(kind === 'office' ? 'office.unlinked' : 'submission.unlinked', out.applicantId, { sourceId }); }
      return { ok: true, applicantId: out.applicantId, orphan: out.orphan };
    },
    // מיזוג של שני תיקים שהם אותו תלמיד. fields: { שדה: 'merge' } = בשדה הזה הערך של התיק שמתמזג גובר
    'POST /api/admissions/match/merge': async ({ me, body }) => {
      needAdm(me, 'manage');
      const keepId = idOf(body?.keepId, 'התיק שנשאר'), mergeId = idOf(body?.mergeId, 'התיק שמתמזג');
      const fields = body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : {};
      const out = await db.tx(q => mergeTx(q, me, keepId, mergeId, fields));
      await settle(out.touched, me.id);
      await ctx.emit?.('applicant.merged', keepId, { mergedId: mergeId });
      return { ok: true, applicantId: keepId, changed: out.changed };
    },
    'POST /api/admissions/match/unmerge': async ({ me, body }) => {
      needAdm(me, 'manage');
      const out = await db.tx(q => unmergeTx(q, me, idOf(body?.id, 'מועמד')));
      await settle(out.touched, me.id);
      await ctx.emit?.('applicant.unmerged', out.keepId, { otherId: out.mergedId });
      return { ok: true, keepId: out.keepId, mergedId: out.mergedId };
    },
    // בדיקה מחדש של כל מה שממתין
    'POST /api/admissions/match/rescan': async ({ me, body }) => {
      needAdm(me, 'manage');
      const season = text(body?.season, 12);
      if (season && !/^[\w-]{1,12}$/.test(season)) throw fail(400, 'מחזור לא תקין');
      return { ok: true, ...(await relinkWaiting({ season: season || null })) };
    },

    'GET /api/admissions/recommenders': async ({ me, url }) => {
      needAdm(me, 'manage');
      const season = await seasonOf(url);
      const rows = (await db.query('SELECT * FROM adm_recommenders ORDER BY name')).rows.map(recommenderOut);
      const got = new Map((await db.query(`SELECT recommender_id AS id, count(*)::int AS n FROM adm_submissions WHERE recommender_id IS NOT NULL AND status = 'submitted' AND season = $1 GROUP BY 1`, [season])).rows.map(r => [r.id, r.n]));
      const now = nowDate();
      const open = new Map();
      for (const i of (await db.query('SELECT recommender_id, expires_at, revoked_at FROM adm_invites WHERE season = $1', [season])).rows) if (inviteState(i, now) === 'open') open.set(i.recommender_id, (open.get(i.recommender_id) ?? 0) + 1);
      return { season, recommenders: rows.map(r => ({ ...r, received: got.get(r.id) ?? 0, openInvites: open.get(r.id) ?? 0 })) };
    },
    'POST /api/admissions/recommenders/save': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = body?.id ? idOf(body.id) : null;
      const saved = await db.tx(q => saveRecommenderTx(q, me, body ?? {}, { id }));
      const again = await relinkWaiting();                    // המלצות שחיכו כי הממליץ לא היה מוכר
      return { ok: true, id: saved, linked: again.linked };
    },
    'POST /api/admissions/recommenders/delete': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = idOf(body?.id);
      await db.tx(async q => {
        const before = (await q.query('SELECT * FROM adm_recommenders WHERE id = $1', [id])).rows[0];
        if (!before) throw fail(404, 'הממליץ לא נמצא');
        await q.query('UPDATE adm_invites SET recommender_id = NULL, revoked_at = COALESCE(revoked_at, now()) WHERE recommender_id = $1', [id]);
        await q.query('DELETE FROM adm_recommenders WHERE id = $1', [id]);
        await admAudit(q, me, 'recommender.delete', id, null, recommenderOut(before));
      });
      return { ok: true };
    },

    // הזמנה: קישור אישי לממליץ עם רשימת התלמידים שמבקשים ממנו המלצה עליהם. המפתח מוחזר פעם אחת ונשמר רק כגיבוב.
    'POST /api/admissions/invite': async ({ me, body }) => {
      needAdm(me, 'manage');
      const recommenderId = idOf(body?.recommenderId, 'ממליץ');
      const ids = uniq(Array.isArray(body.applicantIds) ? body.applicantIds.map(v => String(v)) : []);
      if (!ids.length) throw fail(400, 'לא נבחרו תלמידים');
      if (ids.length > 200) throw fail(400, 'אפשר עד 200 תלמידים בהזמנה אחת');
      const made = await db.tx(async q => {
        const rec = (await q.query('SELECT * FROM adm_recommenders WHERE id = $1', [recommenderId])).rows[0];
        if (!rec) throw fail(404, 'הממליץ לא נמצא');
        const people = (await q.query(`${POOL_SQL} WHERE id = ANY($1) AND merged_into IS NULL`, [ids])).rows.map(applicantOut);
        if (people.length !== ids.length) throw fail(404, 'אחד המועמדים לא נמצא');
        const season = people[0].season;
        if (people.some(a => a.season !== season)) throw fail(400, 'כל התלמידים בהזמנה צריכים להיות מאותו מחזור');
        const to = sendTarget(rec, body.send);
        const invite = (await q.query(`INSERT INTO adm_invites (id, season, recommender_id, applicant_ids, note, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [`inv-${newId(8)}`, season, rec.id, ids, text(body.note, 500) || null, me.id, new Date(nowDate().getTime() + INVITE_DAYS * 86_400_000)])).rows[0];
        const url = await newInviteLink(q, me, invite, to);
        for (const a of people) await logEvent(q, a.id, 'invite.sent', { inviteId: invite.id, recommender: rec.name, channel: to?.channel ?? null }, { actor: 'staff', userId: me.id });
        await admAudit(q, me, 'invite', invite.id, { recommenderId: rec.id, applicants: ids.length, channel: to?.channel ?? null });
        return { invite, rec: recommenderOut(rec), people, url, to };
      });
      let sent = null, sendError = null;
      if (made.to) { try { await deliver(me, made.to.channel, made.to.address, inviteText(made.rec, made.people, made.url)); sent = { channel: made.to.channel, address: made.to.address }; } catch (error) { sendError = error.status && error.status < 500 ? error.message : 'השליחה נכשלה. אפשר להעתיק את הקישור ולשלוח אותו בעצמך.'; } }
      return { ok: true, id: made.invite.id, url: made.url, expiresAt: made.invite.expires_at, sent, sendError, text: inviteText(made.rec, made.people, made.url) };
    },
    // קישור חדש להזמנה קיימת (את הקישור הקודם אי אפשר להציג שוב), ואפשר לשלוח אותו
    'POST /api/admissions/invite/link': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = idOf(body?.id, 'הזמנה');
      const made = await db.tx(async q => {
        const invite = (await q.query('SELECT * FROM adm_invites WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!invite) throw fail(404, 'ההזמנה לא נמצאה');
        if (invite.revoked_at) throw fail(409, 'ההזמנה בוטלה');
        const rec = (await q.query('SELECT * FROM adm_recommenders WHERE id = $1', [invite.recommender_id])).rows[0];
        if (!rec) throw fail(409, 'הממליץ של ההזמנה נמחק');
        const expires = new Date(nowDate().getTime() + INVITE_DAYS * 86_400_000);
        await q.query('UPDATE adm_invites SET expires_at = $2 WHERE id = $1', [id, expires]);
        await q.query(`UPDATE adm_links SET expires_at = now() WHERE invite_id = $1 AND purpose = 'invite' AND expires_at > now()`, [id]);     // הקישור הקודם מפסיק לעבוד
        const to = sendTarget(rec, body.send);
        const url = await newInviteLink(q, me, { ...invite, expires_at: expires }, to);
        const people = (await q.query(`${POOL_SQL} WHERE id = ANY($1)`, [invite.applicant_ids ?? []])).rows.map(applicantOut);
        await admAudit(q, me, 'invite.link', id, { channel: to?.channel ?? null });
        return { rec: recommenderOut(rec), people, url, to, expires };
      });
      let sent = null, sendError = null;
      if (made.to) { try { await deliver(me, made.to.channel, made.to.address, inviteText(made.rec, made.people, made.url)); sent = { channel: made.to.channel, address: made.to.address }; } catch (error) { sendError = error.status && error.status < 500 ? error.message : 'השליחה נכשלה. אפשר להעתיק את הקישור ולשלוח אותו בעצמך.'; } }
      return { ok: true, id, url: made.url, expiresAt: made.expires, sent, sendError, text: inviteText(made.rec, made.people, made.url) };
    },
    'POST /api/admissions/invite/revoke': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = idOf(body?.id, 'הזמנה');
      await db.tx(async q => {
        const invite = (await q.query('SELECT id, revoked_at FROM adm_invites WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!invite) throw fail(404, 'ההזמנה לא נמצאה');
        await q.query('UPDATE adm_invites SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1', [id]);
        await q.query(`UPDATE adm_links SET expires_at = now() WHERE invite_id = $1 AND purpose = 'invite' AND expires_at > now()`, [id]);
        await q.query('DELETE FROM adm_sessions WHERE invite_id = $1', [id]);
        await admAudit(q, me, 'invite.revoke', id);
      });
      return { ok: true };
    },
    'GET /api/admissions/invites': async ({ me, url }) => {
      needAdm(me, 'manage');
      const season = await seasonOf(url);
      const rows = (await db.query(`SELECT i.*, r.name AS rec_name, r.yeshiva AS rec_yeshiva FROM adm_invites i LEFT JOIN adm_recommenders r ON r.id = i.recommender_id WHERE i.season = $1 ORDER BY i.created_at DESC LIMIT 300`, [season])).rows;
      const ids = uniq(rows.flatMap(r => r.applicant_ids ?? []));
      const people = new Map((ids.length ? (await db.query(`${POOL_SQL} WHERE id = ANY($1)`, [ids])).rows : []).map(r => [r.id, applicantOut(r)]));
      const done = new Set((ids.length ? (await db.query(`SELECT DISTINCT s.applicant_id FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = ANY($1) AND s.status = 'submitted' AND f.kind = 'recommendation'`, [ids])).rows : []).map(r => r.applicant_id));
      const now = nowDate();
      return { season, invites: rows.map(i => {
        const list = (i.applicant_ids ?? []).filter(id => people.has(id)).map(id => ({ id, no: people.get(id).no, name: applicantName(people.get(id)), done: done.has(id) }));
        const state = inviteState(i, now);
        return { id: i.id, recommender: { id: i.recommender_id, name: i.rec_name ?? '(ממליץ שנמחק)', yeshiva: i.rec_yeshiva ?? '' }, applicants: list, done: list.filter(a => a.done).length, total: list.length,
          note: i.note ?? '', createdAt: i.created_at, expiresAt: i.expires_at, lastOpenedAt: i.last_opened_at, revokedAt: i.revoked_at, state: state === 'open' && list.length && list.every(a => a.done) ? 'done' : state };
      }) };
    },
    // בקשת המלצות לפי ישיבה: מי בלי המלצה, מקובצים לפי הישיבה שכתבו, עם הממליץ המתאים מהרשימה
    'GET /api/admissions/invite/plan': async ({ me, url }) => {
      needAdm(me, 'manage');
      const season = await seasonOf(url);
      return { season, groups: await invitePlan(season), days: INVITE_DAYS };
    },

    // ייבוא של גיליון טפסים שמולאו. השורות נשמרות בזיכרון של השרת לזמן קצר בלבד, ולעולם לא בקובץ.
    'POST /api/admissions/import/parse': async ({ me, body }) => {
      needAdm(me, 'manage');
      const { form, def, targets } = await importContext(body);
      const table = await readTable(body);
      sweepImports();
      const id = newId(9);
      IMPORTS.set(id, { ...table, formId: form.id, by: me.id, at: Date.now() });
      const mapping = guessImportMapping(table.headers, targets);
      const dateOrder = body.dateOrder === 'mdy' ? 'mdy' : 'dmy';
      return { importId: id, name: table.name, form: { id: form.id, title: form.title, kind: form.kind }, headers: table.headers, total: table.rows.length, targets, mapping,
        sample: table.rows.slice(0, 5), preview: previewRows(def, mapping, table, dateOrder), season: (await settingsOf()).season };
    },
    'POST /api/admissions/import/preview': async ({ me, body }) => {
      needAdm(me, 'manage');
      const table = IMPORTS.get(String(body?.importId ?? ''));
      if (!table || table.by !== me.id) throw fail(410, 'הקובץ כבר לא שמור אצלנו. מעלים אותו שוב.');
      const { def, targets } = await importContext({ formId: table.formId });
      const mapping = cleanMapping(body.mapping, targets, table.headers.length);
      const dateOrder = body.dateOrder === 'mdy' ? 'mdy' : 'dmy';
      let warnings = 0, unnamed = 0;
      const roles = new Map(inputItems(def).map(i => [i.id, i.role]));
      for (const cells of table.rows) { const c = convertImportRow(def, mapping, cells, { dateOrder }); warnings += c.warnings.length; if (!Object.keys(c.answers).some(k => ['firstName', 'lastName'].includes(roles.get(k)))) unnamed++; }
      return { total: table.rows.length, warnings, unnamed, mapping, preview: previewRows(def, mapping, table, dateOrder) };
    },
    'POST /api/admissions/import/run': async ({ me, body }) => {
      needAdm(me, 'manage');
      const table = IMPORTS.get(String(body?.importId ?? ''));
      if (!table || table.by !== me.id) throw fail(410, 'הקובץ כבר לא שמור אצלנו. מעלים אותו שוב.');
      const { form, def, targets } = await importContext({ formId: table.formId });
      const mapping = cleanMapping(body.mapping, targets, table.headers.length);
      const roleOf = new Map(targets.map(t => [t.key, t.role]));
      if (!Object.values(mapping).some(k => ['firstName', 'lastName'].includes(roleOf.get(k)))) throw fail(400, 'צריך למפות לפחות עמודה אחת של שם התלמיד');
      const settings = await settingsOf();
      const season = text(body.season, 12) || settings.season;
      if (!settings.seasons.some(s => s.id === season)) throw fail(400, 'המחזור הזה אינו מוגדר');
      sweepImports();
      const job = { id: newId(9), by: me.id, state: 'running', total: table.rows.length, done: 0, created: 0, skipped: 0, duplicates: 0, failed: 0, warnings: 0, states: {}, rows: [], startedAt: Date.now(), finishedAt: null, stop: false };
      JOBS.set(job.id, job);
      IMPORTS.delete(String(body.importId));
      await admAudit(db, me, 'import', form.id, { rows: table.rows.length, season, file: table.name });
      const work = runImport(job, { table, form, def, mapping, season, dateOrder: body.dateOrder === 'mdy' ? 'mdy' : 'dmy', me, announce: !!body.announce })
        .catch(error => { job.state = 'failed'; job.finishedAt = Date.now(); console.error('admissions import', error); });
      if (table.rows.length <= 60 || body.wait) await work;                           // קובץ קטן: התשובה כבר כוללת את התוצאה
      return { ok: true, job: jobOut(job) };
    },
    'POST /api/admissions/import/stop': async ({ me, body }) => {
      needAdm(me, 'manage');
      const job = JOBS.get(String(body?.id ?? ''));
      if (!job) throw fail(404, 'הייבוא לא נמצא');
      job.stop = true;
      return { ok: true };
    },
    'GET /api/admissions/import/job': async ({ me, url }) => {
      needAdm(me, 'manage');
      const job = JOBS.get(idOf(url.searchParams.get('id'), 'ייבוא'));
      if (!job) throw fail(404, 'הייבוא לא נמצא (ייתכן שהשרת הופעל מחדש). מה שכבר יובא נשמר.');
      return { job: jobOut(job) };
    },
  };

  return {
    routes,
    linkSubmission,
    linkOffice,
    /** כמה ממתינים בכל תור (למסך המועמדים): { unmatchedRecommendations, unmatchedOffice, duplicates } */
    counts,
    /** בדיקה מחדש של כל מה שממתין בלי שיוך */
    rescan: relinkWaiting,
    /** השוואה של שני שמות ישיבה בטקסט חופשי: 'equal' | 'close' | 'differs' | null */
    yeshivaRel,
    sameYeshiva: (a, b) => yeshivaRel(a, b) === 'equal',
    score,
    async onEvent(kind, applicantId) {
      if (!['submission.received', 'submission.imported', 'office.record', 'applicant.created', 'applicant.saved', 'fields.changed'].includes(kind)) return;
      if (!applicantId || busy.has(applicantId)) return;
      busy.add(applicantId);
      try { await rescoreFor(applicantId); } finally { busy.delete(applicantId); }
    },
    _internals: { rescoreFor, mergeTx, unmergeTx, saveRecommenderTx, newInviteLink, IMPORTS, JOBS },
  };
}

// =====================================================================================================================
// נתוני הדגמה של החלק הזה (נקרא מ־src/adm-seed.mjs): ממליצים, הזמנות, והצעות שחושבו באמת
// =====================================================================================================================
/** @param {{ applicants: object[], season: string, now: Date, unlinked: { submissionId: string }[] }} context */
export async function seedDemo(db, cipher, { applicants = [], season = '5788', now = new Date(), unlinked = [] } = {}) {
  if ((await db.query('SELECT count(*)::int AS n FROM adm_recommenders')).rows[0].n) return;
  const m = admMatch({ db, cipher, now: () => now, demo: true, emit: async () => {}, publicBase: () => 'http://talmidim.localhost' });
  const me = { id: 'u-admin', role: 'admin' };
  const RECS = [
    ['הרב שמואל גרינוולד', 'ראש ישיבה', 'צפת', ['+972585550141'], ['rosh.tzfat@example.test']],
    ['הרב יעקב אשכנזי', 'משפיע', 'כפר חב״ד', ['+972585550142'], ['mashpia.kfar@example.test']],
    ['הרב מאיר וילנקין', 'ראש ישיבה', 'קרית גת', ['+972585550143'], ['rosh.kg@example.test']],
    ['הרב אברהם קפלן', 'מגיד שיעור', 'בית שמש', [], ['kaplan.bs@example.test']],
    ['הרב דוד מרוזוב', 'ראש ישיבה', 'טבריה', ['+972585550145'], []],
  ];
  const recIds = [];
  await db.tx(async q => { for (const [name, role, yeshiva, phones, emails] of RECS) recIds.push(await m._internals.saveRecommenderTx(q, me, { name, role, yeshiva, phones, emails })); });
  // ההמלצות שהזריעה השאירה בלי שיוך מחושבות עכשיו באמת (ציון וסיבות אמיתיים במקום אלה שהומצאו)
  for (const u of unlinked) {
    await db.query(`DELETE FROM adm_suggestions WHERE kind = 'submission' AND source_id = $1 AND status = 'open'`, [u.submissionId]);
    await db.query(`UPDATE adm_submissions SET link_state = 'none' WHERE id = $1 AND applicant_id IS NULL`, [u.submissionId]);
    await m.linkSubmission(u.submissionId);
  }
  // כפילויות אמיתיות לפי הציון (הזריעה הוסיפה מועמד כפול)
  await db.query(`DELETE FROM adm_suggestions WHERE kind = 'duplicate' AND status = 'open'`);
  for (const a of applicants.slice(-8)) await m._internals.rescoreFor(a.id);
  // שתי הזמנות: אחת פתוחה לראש ישיבת צפת עם מי שעוד אין לו המלצה, ואחת שפג תוקפה
  const lacking = (await db.query(`SELECT a.id, a.yeshiva FROM adm_applicants a WHERE a.season = $1 AND a.merged_into IS NULL AND a.decision IS NULL
    AND NOT EXISTS (SELECT 1 FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = a.id AND s.status = 'submitted' AND f.kind = 'recommendation') ORDER BY a.no`, [season])).rows;
  const of = name => lacking.filter(a => yeshivaRel(a.yeshiva, name) === 'equal').map(a => a.id);
  const invite = async (recId, ids, daysAgo, days) => {
    if (!ids.length) return;
    await db.tx(async q => {
      const created = new Date(now.getTime() - daysAgo * 86_400_000);
      const inv = (await q.query(`INSERT INTO adm_invites (id, season, recommender_id, applicant_ids, created_by, created_at, expires_at) VALUES ($1,$2,$3,$4,'u-admin',$5,$6) RETURNING *`,
        [`inv-${newId(8)}`, season, recId, ids, created, new Date(created.getTime() + days * 86_400_000)])).rows[0];
      await m._internals.newInviteLink(q, me, inv, null);
    });
  };
  await invite(recIds[0], of('צפת').slice(0, 3), 2, INVITE_DAYS);
  await invite(recIds[2], of('קרית גת').slice(0, 2), 40, INVITE_DAYS);
}
