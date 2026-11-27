// זיהוי שמות של תלמידים מתוך טקסט חופשי: בחירת חברותא בהקלדה, רשימת נוכחים בסמס או בוואטסאפ, וחיפוש בעוזר.
// אותו קוד רץ בדפדפן ובשרת. הוא נשען על הקיצורים שב־names.mjs (מ"מ, יי"צ, שנ"ז) ומוסיף:
// כינויים (מענדי, יוסי, שמוליק, זלמן, לייבי, איצי...), ראשי תיבות (מ.כ, מכ), קיצור עם גרש (שמ׳), כתיב מלא או חסר
// (ו/י, ק/כ, ט/ת, ס/ש, אותיות כפולות, גרש וגרשיים), שם משפחה לפני או אחרי השם הפרטי, שגיאות הקלדה קטנות, ותעתיק לאנגלית.
//
// API (סוכן אחר כותב מולו, לא לשנות):
//   matchName(query, students, { limit })  -> [{ studentId, score, name }]  הטוב ביותר ראשון
//   parseNameList(text, students)          -> { matched: [{ studentId, token, score }], ambiguous: [{ token, candidates }], unknown: [token] }
// students: מערך של תלמידים, בצורה של הדפדפן ({ id, name, lastName, firstName, firstNameFull, nickname, firstNameEn, lastNameEn, father })
// או של השרת ({ id, last_name, first_name, first_name_full, nickname, first_name_en, last_name_en, father_name }). name = השם לתצוגה.
import { expandName } from './names.mjs';

// ===== כינויים =====
// כל שורה היא קבוצה של שמות שנחשבים אותו שם (שם מלא, כינויים, כתיב יידי ותעתיק לאנגלית). שם יכול להופיע בכמה קבוצות.
const NICKNAMES = [
  'מנחם מענדל מענדי מנדי מענדעל מנדל מענדלה מעני מני menachem mendel mendy mendi',
  'יוסף יוסי יוסל יאסל יאסי יוסקה יוסלה יוס yosef yossi yosi joseph yossel',
  'יצחק איצי איציק איצה אייזיק יצחקל איצעלע איצל yitzchak yitzchok itzy itzik isaac',
  'שמואל שמוליק שמולי שמולע שמילי שמואלי שמולקה shmuel shmuly shmuli samuel',
  'שניאור זלמן זלמי זלמנקה שניאורי שניור schneur shneur zalman zalmy',
  'שלמה זלמן שלוימי שלומי שלוימה shlomo shloimy solomon zalman',
  'לוי לויק לוויק levi',
  'יהודה לייב לייבי לייבל ליב יודל יודי יודא yehuda yehudah leib leibel leibi yudi',
  'אריה לייב לייבי לייבל ארי אריק aryeh arye leib leibel ari',
  'אליעזר אלעזר לייזר לייזי לעזער eliezer elazar leizer',
  'דובער דוב בער בערל ברל בערי דובי בערע dovber dov ber berel beri dovi',
  'יששכר ישכר בער yissachar',
  'צבי הירש הערש הערשל הערשי הירשל הירשי צביקה tzvi zvi hirsh hershel hershy',
  'מרדכי מוטי מאטי מוטל מוטקה מרדי mordechai motti moti mottel',
  'משה מוישי מוישה מושי מוישע מוישל moshe moishe moishy moshy',
  'אברהם אבי אברמי אברימי אברמל אבריימי אברום avraham avi avrami abraham',
  'יעקב יענקי יענקל קובי יאנקי יאנקל yaakov yakov yanky yankel jacob',
  'חיים חיימי היימי חיימקה חיימל chaim chaimy haim',
  'אהרן אהרון אהרל ארקה ארלה aharon aaron aron',
  'דוד דודי דוידי dovid david dudi',
  'בנימין בני ביני בנימי binyomin binyamin benny benjamin',
  'שלום שלומי sholom shalom',
  'ישראל שרול סרול ישרול שרוליק yisroel yisrael israel srulik sruli',
  'פינחס פנחס פיני פיניע pinchas pini pinny',
  'אליהו אליה אלי eliyahu eli',
  'יהושע שייע שיע שוקי yehoshua shia',
  'ישעיהו ישעיה שייע שעיה yeshaya shaya',
  'שמעון שימי שימעל shimon shimmy',
  'נתן נתנאל נתי נאטע nosson natan nathan',
  'גדליה גדליהו גדלי gedalya',
  'זאב וועלוול וולף זאבי zev zeev velvel wolf',
  'ראובן רובי רוביק reuven ruvi',
  'יחיאל חיליק yechiel',
  'מיכאל מיכי מיכל michoel michael michi',
  'יוחנן יוחי yochanan',
  'ירחמיאל רחמי ירחמי yerachmiel',
  'אלחנן חנני elchanan',
  'מאיר מאירי מאירקה meir mayer',
  'נחמן נחמי nachman',
  'נחום נחומי nochum nachum',
  'עזריאל עזרי azriel',
  'שמריהו שמריה שמרי shmaryahu',
  'דניאל דני daniel danny',
  'יונתן יהונתן יוני yonatan yoni jonathan',
  'אשר אשי אנשיל אנשל asher anshel',
  'גבריאל גבי gavriel gabi',
  'רפאל רפי רפול refael rafi',
  'עקיבא קיבי akiva',
  'מתתיהו מתי matisyahu',
  'יקותיאל קותי yekusiel',
  'נפתלי טולי הירץ naftali tuli',
  'טוביה טובי טוביע tuvia tuvi',
  'שאול שאולי shaul',
  'אלימלך מיילך elimelech meilech',
  'בצלאל צלאל betzalel',
  'מנשה מני menashe',
  'ברוך בוריך ברוכי boruch baruch',
  'שמחה שמחי simcha',
  'שרגא פייבל פייביש פייבי shraga feivel',
  'חנוך העניך הענך chanoch henoch',
  'נח נחי noach',
  'יואל יואלי yoel joel',
  'שבתי שעפטל shabsi',
  'הלל hillel', 'עמרם amram', 'פרץ peretz', 'אורי uri', 'עזרא ezra', 'פסח pesach', 'אפרים efraim', 'זושא זוסיא zusha',
];

// ===== נרמול =====
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const MARKS = /["״׳'`’‘”“]/;
const strip = s => String(s ?? '').normalize('NFC').replace(/[֑-ׇֽֿׁׂׅׄ]/g, '').toLowerCase();
/** מילה אחת: בלי ניקוד, גרשיים ופיסוק, ואותיות סופיות כרגילות */
const norm = w => strip(w).replace(/[^א-תa-z0-9]/g, '').replace(/[ךםןףץ]/g, c => FINALS[c]);
const isLatin = w => /^[a-z]+$/.test(w);

/** שלד עיצורים: משאיר את האות הראשונה, מוחק אותיות אהו"י באמצע (ה סופית נשארת), מאחד ק/כ, ט/ת, ס/ש ואותיות כפולות */
function skeleton(n) {
  if (!n) return '';
  if (isLatin(n)) n = translit(n);
  let s = n.replace(/וו/g, 'ב').replace(/[קטש]/g, c => ({ 'ק': 'כ', 'ט': 'ת', 'ש': 'ס' }[c]));
  const first = s[0];
  let rest = s.slice(1);
  const lastH = rest.endsWith('ה');
  rest = rest.replace(/[אעויה]/g, '');
  if (lastH) rest += 'ה';
  return (first + rest).replace(/(.)\1+/g, '$1');
}

/** תעתיק גס מאנגלית לעיצורים בעברית, רק כדי להשוות שלדים */
function translit(w) {
  let s = w.replace(/sch|sh/g, 'ש').replace(/ch|kh/g, 'ח').replace(/tz|ts/g, 'צ').replace(/zh/g, 'ז').replace(/th/g, 'ת').replace(/ph/g, 'פ').replace(/ck/g, 'כ');
  const map = { b: 'ב', c: 'כ', d: 'ד', f: 'פ', g: 'ג', h: 'ה', j: 'י', k: 'כ', l: 'ל', m: 'מ', n: 'נ', p: 'פ', q: 'כ', r: 'ר', s: 'ס', t: 'ת', v: 'ב', w: 'ב', x: 'כס', y: 'י', z: 'ז' };
  let out = '';
  for (const [i, c] of [...s].entries()) out += map[c] ?? (/[aeiou]/.test(c) ? (i === 0 ? 'א' : 'ו') : c);
  return out;
}

/** מרחק עריכה, עם יציאה מוקדמת כשהוא כבר גדול מ־max */
function lev(a, b, max) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev[j - 2] + 1);   // החלפת שתי אותיות סמוכות
      if (cur[j] < low) low = cur[j];
    }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// ===== קבוצות הכינויים, מנורמלות =====
const GROUPS = new Map();          // מילה מנורמלת -> קבוצות (מספרים)
NICKNAMES.forEach((line, gi) => {
  for (const w of line.split(/\s+/)) {
    const n = norm(w);
    if (!n) continue;
    if (!GROUPS.has(n)) GROUPS.set(n, new Set());
    GROUPS.get(n).add(gi);
  }
});
const sameGroup = (a, b) => { const ga = GROUPS.get(a); const gb = GROUPS.get(b); if (!ga || !gb) return false; for (const g of ga) if (gb.has(g)) return true; return false; };

const ABBR_KEYS = new Set(['ממ', 'ייצ', 'יוצ', 'שז', 'שנז', 'שדב', 'לויצ', 'דב']);   // מתוך names.mjs: קיצורים שנפתחים לשם מלא

// ===== הכנת רשימת התלמידים (פעם אחת לכל רשימה) =====
const prepared = new WeakMap();
const words = text => strip(String(text ?? '').replace(/[()[\]{}]/g, ' ').replace(/[-־_/]/g, ' ')).split(/\s+/).map(norm).filter(Boolean);
const part = (kind, n) => ({ kind, n, skel: skeleton(n) });

function prep(students) {
  const hit = prepared.get(students);
  if (hit) return hit;
  const list = [];
  for (const s of students ?? []) {
    if (!s) continue;
    const id = s.id ?? s.studentId;
    if (id == null) continue;
    const last = s.lastName ?? s.last_name ?? '';
    const firstDisplay = s.firstName ?? s.first_name ?? '';
    const firstFull = s.firstNameFull ?? s.first_name_full ?? '';
    const name = s.name ?? s.displayName ?? `${last} ${firstDisplay}`.trim();
    const parts = [];
    const seen = new Set();
    const add = (kind, n) => { const k = `${kind}|${n}`; if (n && !seen.has(k)) { seen.add(k); parts.push(part(kind, n)); } };
    const lastWords = words(last);
    for (const w of lastWords) add('last', w);
    // השם הפרטי: כפי שמוצג (עם הקיצורים פתוחים) וכפי שנשמר במלואו
    const firstWords = [...new Set([...words(expandName(firstDisplay)), ...words(firstFull)])];
    for (const w of firstWords) add('first', w);
    for (const w of words(s.nickname)) add('nick', w);
    for (const w of words(s.lastNameEn ?? s.last_name_en)) add('last', w);
    for (const w of words(s.firstNameEn ?? s.first_name_en)) add('first', w);
    for (const w of words(s.father ?? s.fatherName ?? s.father_name)) add('father', w);
    if (!lastWords.length && !firstWords.length) for (const w of words(name)) add('first', w);   // רק שם לתצוגה
    const abbr = norm(firstDisplay);
    const firstInitials = words(firstFull || expandName(firstDisplay)).map(w => w[0]);
    list.push({ id: String(id), name, parts, abbr: MARKS.test(firstDisplay) ? abbr : null, nameKey: words(name).join(' '),
      fullKey: `${lastWords.join(' ')} ${firstWords.join(' ')}`.trim(), firstInitials, lastInitial: lastWords[0]?.[0] ?? null,
      lastCount: lastWords.length, firstCount: firstWords.length });
  }
  const out = { list, memo: new Map() };
  prepared.set(students, out);
  return out;
}

// ===== פירוק השאילתה למילים =====
/**
 * כל מילה: n (מנורמלת), mark (היה בה גרש, גרשיים או נקודה), initials (רצף אותיות של ראשי תיבות), prefix (קיצור עם גרש בסוף: שמ׳).
 * קיצור מוכר (מ"מ, יי"צ) נפתח לשם המלא.
 */
function queryWords(text, { lastPrefix = false } = {}) {
  const raw = strip(String(text ?? '').replace(/[()[\]{},;:!?]/g, ' ').replace(/[-־_/]/g, ' ')).split(/\s+/).filter(Boolean);
  const out = [];
  raw.forEach((token, i) => {
    const n = norm(token);
    if (!n) return;
    const last = i === raw.length - 1;
    if (ABBR_KEYS.has(n) && (MARKS.test(token) || n.length >= 3)) {
      for (const w of words(expandName(n))) out.push({ n: w, token, weight: 1, fromAbbr: true });
      return;
    }
    // ראשי תיבות: אותיות מופרדות בנקודה / גרש / גרשיים (מ.כ, מ"כ, י.ל.), או 2–3 אותיות בלי תנועות (מכ)
    const marked = /^[א-ת]([.״"'׳`][א-ת])+[.״"'׳`]?$/.test(token);
    const prefixMark = /^[א-ת]{1,5}[׳'`.]$/.test(token);         // שמ׳ = שם שמתחיל ב"שמ"
    const bareShort = /^[א-ת]{2,3}$/.test(n) && !/[ויא]/.test(n.slice(1)) && raw.length <= 2;
    out.push({ n, token, weight: 1, initials: marked ? n : bareShort ? n : null, initialsMarked: marked, prefix: prefixMark && !marked, lastPrefix: lastPrefix && last && !marked && !prefixMark, latin: isLatin(n), skel: skeleton(n) });
  });
  return out;
}

// ===== ציון של מילה מול חלק משם =====
function wordScore(q, p, memo) {
  const key = `${q.n}|${q.prefix ? 1 : 0}${q.lastPrefix ? 1 : 0}|${p.n}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const s = computeWordScore(q, p);
  if (memo.size > 200_000) memo.clear();
  memo.set(key, s);
  return s;
}
function computeWordScore(q, p) {
  const a = q.n, b = p.n;
  if (a === b) return 1;
  if (q.prefix) return b.startsWith(a) ? (a.length >= 2 ? 0.75 : 0.5) : a.length >= 4 ? computeWordScore({ ...q, prefix: false }, p) : 0;
  const qs = q.skel ?? skeleton(a);
  if (sameGroup(a, b)) return 0.88;
  if (qs.length >= 2 && qs === p.skel) return isLatin(a) && !isLatin(b) ? 0.75 : 0.9;
  let best = 0;
  if (isLatin(a) === isLatin(b)) {
    const len = Math.min(a.length, b.length);
    const d = lev(a, b, 2);
    if (d === 1 && len >= 4) best = 0.8;
    else if (d === 1 && len === 3) best = 0.62;
    else if (d === 2 && len >= 7) best = 0.7;
  }
  if (best < 0.7 && qs.length >= 3 && p.skel.length >= 3 && lev(qs, p.skel, 1) <= 1) best = Math.max(best, 0.68);
  if (q.lastPrefix && b.startsWith(a)) best = Math.max(best, a.length >= 3 ? 0.66 : a.length === 2 ? 0.55 : 0.4);
  else if (a.length >= 3 && b.length > a.length && b.startsWith(a) && !isLatin(a)) best = Math.max(best, 0.6);
  // כינוי בכתיב אחר (מענדעל ~ מנדל): שלד שווה לשלד של אחד מבני הקבוצה של המילה בשם
  if (best < 0.8 && qs.length >= 3) {
    for (const g of GROUPS.get(b) ?? []) {
      for (const [w, gs] of GROUPS) if (gs.has(g) && skeleton(w) === qs) { best = Math.max(best, 0.82); break; }
      if (best >= 0.82) break;
    }
  }
  return best;
}

/** כמה השאילתה מכסה מהשם: משפחה ופרטי (או כינוי) = מלא; רק משפחה, רק פרטי או רק כינוי = פחות ודאי */
function cover(c) {
  if (c.last && (c.first || c.nick)) return 1;
  if (c.first && c.nick) return 0.95;
  if (c.nick) return 0.86;
  if (c.last) return c.father ? 0.9 : 0.8;
  if (c.first) return c.father ? 0.8 : 0.7;
  return 0.5;
}

/** ציון של תלמיד אחד מול השאילתה (0..1) */
function scoreEntry(qw, e, memo) {
  if (!qw.length) return 0;
  const used = new Set();
  let total = 0, weights = 0;
  const covered = { last: false, first: false, nick: false, father: false };
  let fatherMode = false;
  let coveredWords = 0;
  for (const q of qw) {
    if ((q.n === 'בר' || (q.n === 'בן' && !e.parts.some(p => p.kind === 'last' && p.n === 'בן'))) && weights > 0) { fatherMode = true; continue; }
    let best = 0, bestIdx = -1, bestKinds = null, w = q.weight;
    // הקיצור כפי שהוא רשום בשם לתצוגה (מ"מ = מ"מ)
    if (e.abbr && q.n === e.abbr && !fatherMode) { best = 1; bestKinds = ['first']; }
    if (q.initials && !fatherMode && best < 1) {
      const r = initialsScore(q, e);
      if (r && r.score > best) { best = r.score; bestKinds = r.kinds; w = 1; }
    }
    if (best < 1) {
      e.parts.forEach((p, i) => {
        if (used.has(i)) return;
        if (fatherMode ? p.kind !== 'father' : p.kind === 'father') return;
        let s = wordScore(q, p, memo);
        if (!s) return;
        // שוויון: עדיף חלק מסוג שעוד לא כוסה (משפחה / פרטי)
        const fresh = !covered[p.kind] ? 0.0001 : 0;
        if (s + fresh > best + (bestIdx >= 0 && !covered[e.parts[bestIdx].kind] ? 0.0001 : 0)) { best = s; bestIdx = i; bestKinds = [p.kind]; }
      });
    }
    if (bestIdx >= 0) { used.add(bestIdx); coveredWords += 1; }
    else if (bestKinds && bestKinds.length) coveredWords += (bestKinds.includes('first') ? e.firstCount : 0) + (bestKinds.includes('last') ? e.lastCount : 0);
    if (best > 0 && bestKinds) for (const k of bestKinds) covered[k === 'father' ? 'father' : k] = true;
    total += best * w;
    weights += w;
  }
  if (!weights) return 0;
  const base = total / weights;
  const nameWords = e.lastCount + e.firstCount || 1;
  const completeness = Math.min(1, coveredWords / nameWords);
  let score = base * cover(covered) * (0.95 + 0.05 * completeness);
  if (covered.father) score = Math.min(1, score + 0.03);
  return score;
}

/** ראשי תיבות מול השם: פרטי+משפחה, משפחה+פרטי, או רק הפרטי */
function initialsScore(q, e) {
  const letters = [...q.n];
  const F = e.firstInitials, L = e.lastInitial;
  if (!F.length || !L) return null;
  const both = q.initialsMarked ? (letters.length >= 3 ? 0.68 : 0.64) : 0.62;
  for (let k = F.length; k >= 1; k--) {
    const f = F.slice(0, k).join('');
    if (q.n === f + L || q.n === L + f) return { score: both, kinds: ['first', 'last'] };
  }
  if (q.n === F.join('') && letters.length >= 2) return { score: 0.5, kinds: ['first'] };
  return null;
}

/**
 * התלמידים שהכי מתאימים לטקסט, מהטוב ביותר.
 * @param {string} query
 * @param {object[]} students
 * @param {{ limit?: number, min?: number }} [options]
 * @returns {{ studentId: string, score: number, name: string }[]}
 */
export function matchName(query, students, { limit = 8, min = 0.3 } = {}) {
  const { list, memo } = prep(students);
  const qw = queryWords(query, { lastPrefix: true });
  if (!qw.length) return [];
  return rank(qw, list, memo, String(query ?? ''), min).slice(0, Math.max(1, limit));
}

function rank(qw, list, memo, raw, min) {
  const exact = words(raw).join(' ');
  const out = [];
  for (const e of list) {
    let score = scoreEntry(qw, e, memo);
    // השם לתצוגה בדיוק, או משפחה+פרטי מלא בדיוק (בכל סדר)
    if (exact && (exact === e.nameKey || exact === e.fullKey || exact === e.fullKey.split(' ').reverse().join(' '))) score = Math.max(score, 1);
    if (score >= min) out.push({ studentId: e.id, score: Math.round(score * 1000) / 1000, name: e.name });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'he'));
}

// ===== רשימת שמות =====
export const MATCH_MIN = 0.6;          // מעל זה: מזוהה (אם אין מועמד קרוב אחר)
const CAND_MIN = 0.45;                 // מעל זה: מועמד ("לא בטוח")
const TIE = 0.06;                      // הפרש קטן מזה בין שני המועמדים הראשונים = לא חד־משמעי
const MAX_WORDS = 5;
// מילים שאינן שמות ושכיחות ברשימה ("נוכחים היום:", "תודה"). אם המילה כן מתאימה לשם, היא נספרת כשם.
const FILLER = new Set(['ו', 'נוכחים', 'נוכחות', 'נכחו', 'היו', 'הגיעו', 'רשימת', 'רשימה', 'תלמידים', 'התלמידים', 'בחורים', 'הבחורים', 'סדר', 'בסדר', 'היום', 'אתמול', 'תודה', 'רבה', 'שלום', 'של', 'עם', 'את', 'וגם', 'גם', 'רק', 'אלו', 'אלה', 'הם', 'ה', 'ב', 'ל', 'present', 'and', 'thanks'].map(norm));

/**
 * פירוק טקסט לרשימת תלמידים: מפריד בפסיקים, בשורות, במספור, ב"ו" שמחברת שמות, וגם ברווחים בלבד (לפי מה שמתאים לשמות).
 * @returns {{ matched: {studentId: string, token: string, score: number}[], ambiguous: {token: string, candidates: {studentId: string, score: number, name: string}[]}[], unknown: string[] }}
 */
export function parseNameList(text, students) {
  const { list, memo } = prep(students);
  const result = { matched: [], ambiguous: [], unknown: [] };
  const best = new Map();                    // studentId -> index ב־matched
  const segCache = new Map();
  const candidatesOf = segText => {
    if (segCache.has(segText)) return segCache.get(segText);
    const qw = queryWords(segText);
    const r = qw.length ? rank(qw, list, memo, segText, CAND_MIN).slice(0, 6) : [];
    segCache.set(segText, r);
    return r;
  };
  for (const segment of splitSegments(text)) {
    const tokens = segment.split(/\s+/).map(t => t.replace(/^[.,:;!?]+|[,:;!?]+$/g, '')).filter(t => norm(t));
    if (!tokens.length) continue;
    const n = tokens.length;
    // תכנון דינמי: חלוקה של המילים לשמות (1–5 מילים לכל שם), מילות מילוי ומילים לא מזוהות
    const bestAt = Array(n + 1).fill(-Infinity);
    const how = Array(n + 1).fill(null);
    bestAt[0] = 0;
    for (let i = 0; i < n; i++) {
      if (bestAt[i] === -Infinity) continue;
      const tryStep = (j, value, info) => { if (bestAt[i] + value > bestAt[j]) { bestAt[j] = bestAt[i] + value; how[j] = { from: i, ...info }; } };
      if (FILLER.has(norm(tokens[i]))) tryStep(i + 1, -0.02, { type: 'filler' });
      tryStep(i + 1, -0.5, { type: 'unknown' });
      for (let len = 1; len <= Math.min(MAX_WORDS, n - i); len++) {
        const variants = [tokens.slice(i, i + len)];
        // "ולוי יוסי": ו החיבור בתחילת שם (רק אם בלעדיה זה מתאים יותר)
        const w0 = norm(tokens[i]);
        if (w0.length >= 3 && w0.startsWith('ו') && !w0.startsWith('וו')) variants.push([tokens[i].replace(/^ו/, ''), ...tokens.slice(i + 1, i + len)]);
        for (const v of variants) {
          const segText = v.join(' ');
          const cands = candidatesOf(segText);
          if (!cands.length) continue;
          const top = cands[0].score;
          if (len === 1 && FILLER.has(norm(v[0])) && top < 0.75) continue;      // "שלום" בפתיחה: מילת מילוי, לא כל מי ששמו שלום
          tryStep(i + len, top * len - 0.3, { type: 'name', text: tokens.slice(i, i + len).join(' '), query: segText, cands });
        }
      }
    }
    // שחזור הבחירה
    const steps = [];
    for (let j = n; j > 0; j = how[j].from) steps.unshift(how[j]);
    let pendingUnknown = [];
    const flushUnknown = () => { if (pendingUnknown.length) { result.unknown.push(pendingUnknown.join(' ')); pendingUnknown = []; } };
    steps.forEach((st, k) => {
      if (st.type === 'unknown') { pendingUnknown.push(tokens[st.from]); return; }
      flushUnknown();
      if (st.type !== 'name') return;
      const [top, second] = st.cands;
      const close = st.cands.filter(c => c.score >= top.score - 0.15 && c.score >= CAND_MIN).slice(0, 5);
      if (top.score >= MATCH_MIN && (!second || top.score - second.score >= TIE)) {
        const prev = best.get(top.studentId);
        if (prev == null) { best.set(top.studentId, result.matched.length); result.matched.push({ studentId: top.studentId, token: st.text, score: top.score }); }
        else if (result.matched[prev].score < top.score) result.matched[prev] = { studentId: top.studentId, token: st.text, score: top.score };
      } else {
        result.ambiguous.push({ token: st.text, candidates: close });
      }
      void k;
    });
    flushUnknown();
  }
  // "לא בטוח" שאחד המועמדים שלו כבר זוהה בבירור במקום אחר ברשימה: נשאר (אולי זה תלמיד אחר באותו שם)
  return result;
}

/** חלוקה גסה לקטעים: שורות, פסיקים, נקודה־פסיק, תבליטים ומספור */
function splitSegments(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .split(/[\n,;|•·،]+|\s+-\s+|\s+–\s+/)
    .map(s => s.replace(/^\s*(\(?\d{1,3}[.)\-:]|\d{1,3}\s+-|[-*•])\s*/, '').trim())
    .filter(Boolean);
}

/** לבדיקות ולשימוש פנימי: נרמול ושלד של מילה */
export const _internals = { norm, skeleton, lev, queryWords, sameGroup };
