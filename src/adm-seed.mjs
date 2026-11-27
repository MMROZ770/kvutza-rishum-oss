// קבלת תלמידים: נתוני הדגמה מומצאים (מועמדים, טפסים, המלצות). רק בהדגמה (node src/main.mjs --demo) ובבדיקות שמבקשות זאת.
// הכל מומצא וקבוע (בלי Math.random): כ־60 מועמדים של המחזור הנוכחי, מפוזרים על כל השלבים ועל כל תורי החריגים.
// התשובות נוצרות מתוך הגדרות הטפסים שפורסמו, לפי סוג השאלה והתפקיד שלה: כשמשנים את השאלות בבונה, הזריעה ממשיכה לעבוד.
// כל חלק אחר יכול לייצא seedDemo(db, cipher, { applicants, season, now, unlinked }) מהקובץ שלו, והוא נקרא מכאן אחרי הבסיס.
// שגיאה בזריעה של חלק אחד (או של מועמד אחד) נרשמת ב־console.error ואינה עוצרת את השאר.
import { deflateSync } from 'node:zlib';
import { ensureDefaultForms } from './adm-default-forms.mjs';
import { createApplicant, recompute, applicantOut, admSettings } from './adm-core.mjs';
import { formByKind, createSubmission, storeAnswers, saveFile } from './adm-submissions.mjs';
import { inputItems } from '../public/adm-form-core.mjs';
import { GRADES } from '../public/adm-shared.mjs';

const OTHER_PARTS = ['forms', 'flow', 'match', 'messages', 'office', 'public'];
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ===== שמות ופרטים מומצאים =====
const LAST = ['אלטמן', 'בלוי', 'גורביץ', 'דייטש', 'הלפרין', 'וולף', 'זילברשטיין', 'חדד', 'טייכמן', 'יעקובוביץ', 'כץ', 'לנדא', 'מרגליות', 'נחשון', 'סגל', 'עמר', 'פלדמן', 'צוקרמן', 'קרליבך', 'רבינוביץ', 'שטרן', 'תורג׳מן'];
const FIRST = ['מנחם מענדל', 'יוסף יצחק', 'שניאור זלמן', 'לוי יצחק', 'שמואל', 'ישראל', 'דוד', 'משה', 'אברהם', 'חיים', 'יעקב', 'אהרן', 'דובער', 'שלום', 'בנימין', 'נחום', 'מרדכי', 'אליהו', 'פינחס', 'יהודה', 'נתן', 'מאיר', 'צבי'];
const NICK = { 'מנחם מענדל': 'מענדי', 'יוסף יצחק': 'יוסי', 'שניאור זלמן': 'זלמי', 'לוי יצחק': 'לויק', 'שמואל': 'שמוליק', 'דובער': 'בערל' };
const MOTHERS = ['חיה מושקא', 'רבקה', 'שרה', 'דבורה לאה', 'חנה', 'רחל', 'מרים', 'אסתר', 'שטערנא שרה', 'נחמה דינה'];
const CITIES = ['כפר חב״ד', 'ירושלים', 'צפת', 'בני ברק', 'לוד', 'קרית מלאכי', 'נחלת הר חב״ד', 'אלעד', 'ביתר עילית', 'חיפה', 'ברוקלין', 'מונטריאול'];
// שלוש ישיבות מחזיקות כשני שלישים מהמועמדים, כמו במציאות. כמה נכתבות בכמה צורות (כך כותבים התלמידים).
const YESHIVOT = [
  ['צפת', 18, ['צפת', 'צפת', 'צפת', 'ישיבת צפת', 'תות״ל צפת']],
  ['כפר חב״ד', 12, ['כפר חב״ד', 'כפר חב״ד', 'כפ״ח', 'תומכי תמימים כפר חב״ד']],
  ['קרית גת', 10, ['קרית גת', 'קרית גת', 'קריית גת']],
  ['בית שמש', 4, ['בית שמש']], ['טבריה', 3, ['טבריה']], ['תורת אמת', 3, ['תורת אמת', 'תורת אמת ירושלים']], ['קריית אתא', 2, ['קריית אתא']],
  ['בוכארים', 2, ['בוכארים']], ['אור יהודה', 2, ['אור יהודה']], ['מגדל העמק', 2, ['מגדל העמק']], ['ראשון לציון', 1, ['ראשון לציון']], ['לוד', 1, ['לוד']],
];
const YESHIVA_IDS = { 'צפת': 'y0', 'כפר חב״ד': 'y1', 'קרית גת': 'y2', 'לוד': 'y3', 'טבריה': 'y6', 'בוכארים': 'y7', 'אור יהודה': 'y9' };
const RABBIS = ['הרב לוין', 'הרב גרינוולד', 'הרב אשכנזי', 'הרב וילנקין', 'הרב קפלן', 'הרב מרוזוב', 'הרב חיטריק', 'הרב ביסטריצקי'];
const MATERIAL = ['מסכת בבא מציעא, פרק המפקיד', 'מסכת קידושין, פרק ראשון', 'מסכת גיטין, פרק השולח', 'תניא, שער היחוד והאמונה', 'המשך תרס״ו', 'קונטרס ומעין', 'מסכת כתובות, פרק שני', 'לקוטי תורה, פרשת במדבר'];
const GENERIC = ['כן, בעזרת ה׳', 'פרטים נוספים בעל פה', 'אין מה להוסיף', 'כפי שנמסר לראש הישיבה'];
const NOTES = ['מבקש לגור יחד עם חבר מהישיבה.', 'מגיע שבוע אחרי תחילת הזמן בגלל חתונה במשפחה.', 'מבקש חברותא ללימוד נגלה אחר הצהריים.'];
const TAGS = ['אח של תלמיד', 'חו״ל', 'לבדוק'];

/** מחולל מספרים קבוע (אותו זרע = אותה סדרה) */
const rnd = seed => { let x = ((seed + 11) * 2654435761) % 4294967296; return () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; }; };

// ===== תמונות זעירות (PNG שנוצר כאן: צללית על רקע צבעוני) =====
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const PHOTO_COLORS = [[63, 90, 72], [122, 79, 0], [52, 80, 107], [107, 63, 90], [79, 107, 52], [138, 90, 44]];
const photoCache = new Map();
/** תמונת הדגמה: PNG קטן (96×96) בצבע לפי המספר. מיוצא גם לבדיקות. */
export function demoPhoto(index = 0) {
  const k = ((index % PHOTO_COLORS.length) + PHOTO_COLORS.length) % PHOTO_COLORS.length;
  if (photoCache.has(k)) return photoCache.get(k);
  const size = 96;
  const [r, g, b] = PHOTO_COLORS[k];
  const light = [r, g, b].map(v => Math.round(v + (255 - v) * 0.45));
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const head = (x - 48) ** 2 + (y - 38) ** 2 <= 18 ** 2;
      const body = ((x - 48) / 34) ** 2 + ((y - 100) / 40) ** 2 <= 1;
      const c = head || body ? light : [r, g, b];
      raw[row + 1 + x * 3] = c[0]; raw[row + 2 + x * 3] = c[1]; raw[row + 3 + x * 3] = c[2];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  photoCache.set(k, png);
  return png;
}

// ===== תשובות לטופס, לפי סוג השאלה והתפקיד שלה =====
const optionBy = (item, test) => (item.options ?? []).find(o => test.test(o.label ?? '') || test.test(o.id ?? ''));
function pickOption(item, person, r) {
  const options = item.options ?? [];
  if (!options.length) return undefined;
  const label = item.label ?? '';
  const yes = optionBy(item, /^(כן|yes)$/);
  const no = optionBy(item, /^(לא|no)$/);
  if (/סמרטפון|סמארטפון/.test(label)) return (person.flags.smartphone ? yes : no)?.id ?? options[0].id;
  if (/עיסוק|התעסקות/.test(label)) return (person.flags.otherPlans ? yes : no)?.id ?? options[0].id;
  if (/סמיכה/.test(label)) return (no ?? options[0]).id;
  if (/מסוגל/.test(label)) return (person.quality > 0.45 ? (yes ?? options[0]) : options[Math.min(options.length - 1, 2)]).id;
  if (/ציות|מכשירים|כמה זמן/.test(label)) return options[person.quality > 0.5 ? 0 : Math.min(1, options.length - 1)].id;
  return options[r() < 0.75 ? 0 : Math.floor(r() * options.length)].id;
}
function roleOption(item, value) {
  const options = item.options ?? [];
  const hit = options.find(o => o.label === value) ?? options.find(o => String(value).includes(o.label) || String(o.label).includes(value));
  if (hit) return hit.id;
  if (item.allowOther) return `other:${value}`;
  return options[0]?.id;
}
function textFor(item, person, r) {
  const label = item.label ?? '';
  const k = Math.floor(r() * 97);
  if (/ממי|מגיד|איש צוות|משפיע|רב אחר/.test(label)) return RABBIS[k % RABBIS.length];
  if (/חומר|מסכת|לעיונא/.test(label)) return MATERIAL[k % MATERIAL.length];
  if (/בשנים|באילו שנים/.test(label)) return 'תשפ״ה עד תשפ״ז';
  if (/כמה זמן/.test(label)) return person.quality > 0.4 ? 'שנה מלאה' : 'ניסיון לתקופה, ובהמשך להכריע';
  if (/עיסוק|התעסקות/.test(label)) return 'לימודי סמיכה בשעות הערב';
  if (/מכשיר/.test(label)) return 'מכשיר ישן, רק לקשר עם המשפחה';
  if (/הערות|בקשות/.test(label)) return k % 4 === 0 ? NOTES[k % NOTES.length] : undefined;
  if (item.required) return GENERIC[k % GENERIC.length];
  return k % 5 < 2 ? GENERIC[k % GENERIC.length] : undefined;
}
function valueFor(item, person, r, photoId) {
  const role = item.role ? person[item.role] : undefined;
  switch (item.type) {
    case 'text': case 'longtext': return item.role ? role : textFor(item, person, r);
    case 'number': { const min = Number.isFinite(item.min) ? item.min : 1; const max = Number.isFinite(item.max) ? item.max : min + 4; return Math.round(min + r() * (max - min)); }
    case 'choice': case 'select': return item.role ? (role ? roleOption(item, role) : undefined) : pickOption(item, person, r);
    case 'multi': { const options = item.options ?? []; return options.slice(0, 1 + Math.floor(r() * Math.min(3, options.length))).map(o => o.id); }
    case 'grid': {
      const scale = item.scale ?? [];
      const out = {};
      for (const row of item.rows ?? []) {
        const at = Math.round((1 - person.quality) * (scale.length - 1) * 0.8 + (r() - 0.5));
        out[row.id] = scale[Math.min(scale.length - 1, Math.max(0, at))]?.id;
      }
      return out;
    }
    case 'date': return item.role ? role : new Date(person.created - 30 * DAY).toISOString().slice(0, 10);
    case 'phone': return item.role ? role : undefined;
    case 'email': return item.role ? role : undefined;
    case 'photo': return photoId ? [photoId] : undefined;
    case 'consent': return true;
    default: return undefined;                 // file ושאר סוגים שיתווספו: בלי תשובה
  }
}
/** תשובות לכל השאלות של טופס (מה שלא מתאים נזרק בבדיקה של storeAnswers). skip: מזהי שאלות שנשארות בלי תשובה. */
function answersFor(def, person, { seed = 0, photoId = null, skip = [] } = {}) {
  const r = rnd(seed);
  const out = {};
  for (const item of inputItems(def)) {
    if (skip.includes(item.id)) continue;
    let v;
    try { v = valueFor(item, person, r, photoId); } catch { v = undefined; }
    if (v !== undefined && v !== null && v !== '') out[item.id] = v;
  }
  return out;
}

// ===== התוכנית: מי נמצא באיזה שלב ובאיזה תור =====
function plan() {
  const P = [];
  const add = (n, make) => { for (let k = 0; k < n; k++) P.push(make(k)); };
  const cond = (kind, text, blocks, status = 'open', note = '') => ({ kind, text, blocks: blocks ? 'placement' : 'none', status, note });
  // נרשמו בימים האחרונים: ההמלצה עוד לא הגיעה
  add(4, k => ({ q: 1, days: [0.3, 1, 2, 4][k], waiting: k === 0 ? 1 : null, verified: k !== 3 }));
  // חסרה המלצה כבר יותר משבוע
  add(5, k => ({ q: k === 2 ? 2 : 1, days: 8 + k * 3, waiting: k === 1 ? 26 : null, request: k === 4 ? 'answers' : null, incomplete: k === 4 }));
  // התיק נפתח מהמלצה, והמועמד עוד לא מילא שאלון
  add(3, k => ({ q: 0, rec: 1, days: 3 + k * 2, source: 'recommendation' }));
  // נרשם במשרד הגשמי ולא מילא שאלון
  add(2, k => ({ q: 0, rec: 0, days: 2 + k * 3, source: 'office', track: 'office' }));
  // השאלון וההמלצה התקבלו: ממתינים לדירוג
  add(7, k => ({ q: k === 3 ? 2 : 1, rec: k === 5 ? 2 : 1, days: 4 + k * 2, verified: k !== 1 && k !== 6, waiting: [null, 5, null, 72, null, null, 200][k], request: k === 2 ? 'photo' : null, photo: k === 2 ? false : undefined, requestDone: k === 4 }));
  // דורגו, ממתינים להחלטה
  add(7, k => ({ q: 1, rec: 1, days: 9 + k * 2, grade: ['א', 'א-', 'ב+', 'ב', 'ב-', 'ג', 'ג-'][k], waiting: k === 2 ? 30 : k === 5 ? 290 : null }));
  // התקבלו: דרך המשרד, דרך האיגוד, בלי מסלול
  add(7, k => ({ q: 1, rec: 1, days: 14 + k * 2, grade: ['א+', 'א', 'א', 'א-', 'ב+', 'ב', 'ב'][k], decision: 'accepted', track: ['office', 'office', 'union', 'union', null, 'both', 'none'][k], officeMarked: k === 1 || k === 5, unionReported: k === 3, waiting: k === 4 ? 100 : null }));
  // התקבלו בתנאי
  add(5, k => ({ q: 1, rec: 1, days: 15 + k * 2, grade: ['ב-', 'ב-', 'ג+', 'ג', 'ג-'][k], decision: 'conditional', track: k === 3 ? 'union' : 'office', officeMarked: k === 2,
    request: k === 3 ? 'answers' : null,
    conditions: [
      [cond('terms', 'חתימה על התנאים המיוחדים', true)],
      [cond('terms', 'חתימה על התנאים המיוחדים', true, 'done')],
      [cond('deposit', 'משכון', true, 'open', 'סומן Accepted במשרד לפני שניתן המשכון')],
      [cond('deposit', 'משכון גדול', true), cond('other', 'שיחה עם המשגיח בשבוע הראשון', false)],
      [cond('deposit', 'משכון', true, 'done'), cond('terms', 'חתימה על התנאים המיוחדים', true)],
    ][k] }));
  // הגיעו, ועוד לא השתתפו באסיפת ההיכרות
  add(3, k => ({ q: 1, rec: 1, days: 20 + k * 2, grade: ['א', 'ב', 'ג'][k], decision: k === 2 ? 'conditional' : 'accepted', track: k === 1 ? 'union' : 'office', officeMarked: k !== 1, unionReported: k === 1, arrived: 3 - k,
    conditions: k === 2 ? [cond('deposit', 'משכון', true)] : [] }));
  // השתתפו באסיפה, ומשהו מעכב את האישור לשיבוץ
  add(4, k => ({ q: 1, rec: 1, days: 22 + k * 2, grade: ['ג', 'ב-', 'א-', 'ג-'][k], decision: k === 2 ? 'accepted' : 'conditional', track: 'office', officeMarked: true, arrived: 6 - k, assembly: 5 - k, intro: k !== 3,
    hold: k === 2 ? 'ממתין לשיחה עם המשגיח' : null,
    conditions: [[cond('deposit', 'משכון גדול', true, 'open', 'סומן Accepted במשרד לפני שניתן המשכון. האישור לשיבוץ מעוכב עד שיינתן.')], [cond('terms', 'חתימה על התנאים המיוחדים', true)], [], [cond('deposit', 'משכון', true)]][k] }));
  // מאושרים לשיבוץ: חלק כבר נפתחו כתלמידים
  add(7, k => ({ q: 1, rec: 1, days: 26 + k * 2, grade: ['א+', 'א', 'ב+', 'א', 'א-', 'ב', 'ב-'][k], decision: k === 2 || k === 6 ? 'conditional' : 'accepted', track: k === 6 ? 'union' : 'office', officeMarked: k !== 6, unionReported: k === 6,
    arrived: 9 - k, assembly: 8 - k, intro: true, student: k >= 3 && k <= 5 ? k - 3 : null,
    conditions: k === 2 ? [cond('terms', 'חתימה על התנאים המיוחדים', true, 'done'), cond('other', 'להביא אישור מראש הישיבה', false)] : k === 6 ? [cond('deposit', 'משכון', true, 'done')] : [] }));
  // בהמתנה, לא התקבלו, ביטל
  add(5, k => ({ q: 1, rec: k === 4 ? 0 : 1, days: 18 + k * 3, grade: [null, 'ג-', 'ג-', 'ג', null][k], decision: ['waitlist', 'waitlist', 'rejected', 'rejected', 'withdrawn'][k], decisionNote: ['ממתינים למקום פנוי', '', '', '', 'הודיע שנשאר בישיבתו'][k] }));
  // שלב שנקבע ידנית
  add(1, () => ({ q: 1, rec: 0, days: 11, manualStage: 'ready', note: 'ההמלצה נמסרה בטלפון. אפשר לדרג.' }));
  return P;
}

function yeshivaOf(i) {
  let at = (i * 37) % 60;
  for (const [name, weight, spellings] of YESHIVOT) { if (at < weight) return { name, text: spellings[i % spellings.length] }; at -= weight; }
  return { name: YESHIVOT[0][0], text: YESHIVOT[0][0] };
}
function personOf(i, p, start) {
  const firstName = FIRST[(i * 3 + Math.floor(i / LAST.length)) % FIRST.length];
  const lastName = LAST[(i * 7) % LAST.length];
  const yeshiva = yeshivaOf(i);
  const israeli = i % 5 !== 2 && i % 5 !== 4;
  const n = String(1000 + i);
  const rank = p.grade ? GRADES.indexOf(p.grade) : -1;
  const quality = rank >= 0 ? 1 - rank / 8 : [0.95, 0.8, 0.9, 0.6, 0.75, 0.4, 0.85, 0.3][i % 8];
  const rabbi = RABBIS[YESHIVOT.findIndex(y => y[0] === yeshiva.name) % RABBIS.length];
  return {
    i, firstName, lastName, nickname: i % 3 === 0 ? NICK[firstName] : undefined,
    birthDate: `${2006 + (i % 3)}-${String(1 + ((i * 5) % 12)).padStart(2, '0')}-${String(1 + ((i * 11) % 27)).padStart(2, '0')}`,
    phone: i % 7 === 3 ? undefined : israeli ? `+97258555${n}` : `+1929555${n}`,
    email: i % 4 === 1 ? undefined : `talmid${n}@example.test`,
    fatherName: FIRST[(i * 5 + 2) % FIRST.length], motherName: MOTHERS[i % MOTHERS.length],
    fatherPhone: israeli ? `+97252555${n}` : `+1718555${n}`, motherPhone: i % 3 === 1 ? undefined : israeli ? `+97254555${n}` : `+1347555${n}`,
    fatherEmail: `abba${n}@example.test`, motherEmail: i % 2 ? `ima${n}@example.test` : undefined,
    city: israeli ? CITIES[i % 10] : CITIES[10 + (i % 2)], country: israeli ? 'ישראל' : i % 5 === 2 ? 'ארה״ב' : 'קנדה',
    yeshiva: yeshiva.text, yeshivaName: yeshiva.name, yeshivaId: YESHIVA_IDS[yeshiva.name] ?? null,
    yeshivaKetana: `ישיבה קטנה ${CITIES[(i * 3) % 10]}`, friends: `${FIRST[(i + 4) % FIRST.length]} ${LAST[(i * 7 + 5) % LAST.length]}`,
    recName: rabbi, recRole: 'ראש ישיבה', recYeshiva: `תומכי תמימים ${yeshiva.name}`, recPhone: `+97253555${String(2000 + YESHIVOT.findIndex(y => y[0] === yeshiva.name))}`,
    recEmail: `yeshiva${YESHIVOT.findIndex(y => y[0] === yeshiva.name)}@example.test`,
    quality, flags: { smartphone: quality < 0.5 && i % 2 === 0, otherPlans: i % 13 === 5 },
    created: start - p.days * DAY,
  };
}
const STUDENT_ROLES = ['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherPhone', 'motherPhone', 'fatherEmail', 'motherEmail', 'city', 'country', 'yeshiva'];
const identOf = (person, keys = STUDENT_ROLES) => Object.fromEntries(keys.filter(k => person[k] != null).map(k => [k, person[k]]));
const iso = ms => new Date(ms).toISOString();

async function seedBase(db, cipher, { settings, start }) {
  const season = settings.season;
  const forms = { applicant: await formByKind(db, 'applicant'), recommendation: await formByKind(db, 'recommendation') };
  for (const kind of Object.keys(forms)) if (!forms[kind]?.published || !forms[kind].version) forms[kind] = null;
  const users = new Set((await db.query("SELECT id FROM users WHERE id IN ('u-admin', 'u-manager', 'u-mashgiach')")).rows.map(r => r.id));
  const admin = users.has('u-admin') ? 'u-admin' : null;
  const manager = users.has('u-manager') ? 'u-manager' : admin;
  const grader = users.has('u-mashgiach') ? 'u-mashgiach' : admin;
  const students = (await db.query("SELECT id, first_name, last_name FROM students WHERE id IN ('s001', 's002', 's003') ORDER BY id")).rows;
  const photoItem = forms.applicant ? inputItems(forms.applicant.published).find(i => i.type === 'photo') : null;
  const askable = forms.applicant ? inputItems(forms.applicant.published).filter(i => i.required && !i.role && ['text', 'longtext'].includes(i.type) && !i.showIf).slice(0, 2).map(i => i.id) : [];
  const unlinked = [];
  const made = [];

  /** טופס שמולא: נוצר, נבדק ונשמר דרך אותו קוד שמשמש את האתר, ואז מסומן כנשלח */
  async function submit(kind, person, { applicantId = null, at, verified = true, photo = false, skip = [], seed = 0, linkState = null, source = 'public' }) {
    const form = forms[kind];
    if (!form) return null;
    const row = await createSubmission(db, { form, season, source, applicantId, db });
    let photoId = null;
    if (photo && kind === 'applicant' && photoItem) {
      photoId = (await saveFile(db, { kind: 'photo', submissionId: row.id, applicantId, questionId: photoItem.id, filename: 'photo.png', mime: 'image/png', bytes: demoPhoto(person.i) })).id;
    }
    const out = await storeAnswers(db, cipher, row, form.published, answersFor(form.published, person, { seed: person.i * 31 + seed, photoId, skip }), { partial: true, settings });
    const contacts = [];
    if (kind === 'applicant') {
      const target = person.phone ? ['phone', person.phone] : ['email', person.email ?? person.fatherEmail];
      contacts.push({ kind: target[0], value: target[1], verifiedAt: verified ? iso(at) : null, via: verified ? 'code' : null });
    } else if (person.recPhone) contacts.push({ kind: 'phone', value: person.recPhone, verifiedAt: iso(at), via: 'code' });
    await db.query(`UPDATE adm_submissions SET status = 'submitted', submitted_at = $2, created_at = $2, updated_at = $2, contacts = $3, link_state = $4 WHERE id = $1`,
      [row.id, iso(at), JSON.stringify(contacts), linkState ?? (applicantId ? 'auto' : 'unmatched')]);
    return { id: row.id, photoId, ident: out.ident, title: form.title };
  }

  const P = plan();
  for (const [i, p] of P.entries()) {
    try {
      const person = personOf(i, p, start);
      const handed = p.student != null ? students[p.student] : null;
      if (handed) { person.firstName = handed.first_name; person.lastName = handed.last_name; }
      if (i === 5) { person.lastName = LAST[(4 * 7) % LAST.length]; person.fatherName = FIRST[(4 * 5 + 2) % FIRST.length]; person.fatherPhone = '+972525551004'; person.fatherEmail = 'abba1004@example.test'; }   // אח של מועמד 4: אותו אב, שם ותאריך לידה אחרים
      const created = person.created;
      const at = fraction => created + Math.max(0, p.days * fraction) * DAY;
      const source = p.source ?? 'submission';
      const ident = source === 'recommendation' ? identOf(person, ['firstName', 'lastName', 'birthDate']) : identOf(person);
      if (source === 'recommendation') ident.yeshiva = person.yeshivaName;
      const a = await createApplicant(db, { season, ident, source, actor: source === 'submission' ? 'applicant' : source === 'recommendation' ? 'recommender' : 'office' });
      const events = [];
      const ev = (kind, data, when, actor = 'staff', userId = admin) => events.push([a.id, iso(when), actor, actor === 'staff' ? userId : null, kind, JSON.stringify(data)]);
      const set = { created_at: iso(created), yeshiva_id: person.yeshivaId };
      const wantPhoto = p.photo ?? (i % 4 !== 0);

      // שאלונים (לפעמים שניים: המועמד מילא פעמיים, עם שינויים קטנים)
      for (let n = 0; n < (p.q ?? 0); n++) {
        const second = n > 0;
        const who = second ? { ...person, city: CITIES[(i + 3) % 10], email: person.email ?? `talmid${1000 + i}b@example.test`, quality: Math.max(0, person.quality - 0.2) } : person;
        const sub = await submit('applicant', who, { applicantId: a.id, at: at(second ? 0.35 : 0) + (second ? 0 : 20 * 60_000), verified: p.verified !== false, photo: wantPhoto && !second,
          skip: p.incomplete ? askable : [], seed: n });
        if (!sub) break;
        if (sub.photoId) set.photo_file = sub.photoId;
        if (!second && sub.ident?.yeshiva) set.yeshiva = sub.ident.yeshiva;      // כפי שנבחר או נכתב בשאלון
        if (!second) set.details = JSON.stringify(Object.fromEntries(['friends', 'yeshivaKetana'].filter(k => sub.ident?.[k]).map(k => [k, sub.ident[k]])));
        ev('submission.linked', { submissionId: sub.id, state: 'auto', formKind: 'applicant', formTitle: sub.title, second }, at(second ? 0.35 : 0) + 20 * 60_000, 'applicant');
      }
      // המלצות
      for (let n = 0; n < (p.rec ?? 0); n++) {
        const who = n ? { ...person, recName: RABBIS[(i + 3) % RABBIS.length], recRole: 'משפיע', recPhone: `+97253555${3000 + i}`, recEmail: `mashpia${i}@example.test` } : person;
        const when = source === 'recommendation' ? created + 60_000 : at(0.3 + n * 0.1);
        const sub = await submit('recommendation', who, { applicantId: a.id, at: when, seed: 100 + n });
        if (!sub) break;
        ev('submission.linked', { submissionId: sub.id, state: 'auto', formKind: 'recommendation', formTitle: sub.title, by: who.recName }, when, 'recommender');
        if (p.grade || (p.rec && !p.decision)) set.grade_hint = GRADES[Math.min(8, Math.max(0, Math.round((1 - person.quality) * 8 + (i % 3) - 1)))];
      }
      if (p.incomplete) set.missing = ['answers'];

      // בקשות השלמה
      const requests = [];
      if (p.request) {
        const items = p.request === 'photo' ? (photoItem ? [photoItem.id] : []) : askable;
        const text = p.request === 'photo' ? 'נא להעלות תמונה ברורה ועדכנית.' : 'חסרים פרטים על הלימודים בשנה האחרונה. נא להשלים.';
        requests.push({ id: `rq-${i}`, text, items, at: iso(at(0.5)), by: manager, doneAt: null });
        ev('request.added', { id: `rq-${i}`, text, items }, at(0.5), 'staff', manager);
      }
      if (p.requestDone) {
        requests.push({ id: `rq-${i}d`, text: 'נא לכתוב את שם הישיבה הקטנה במלואו.', items: [], at: iso(at(0.3)), by: manager, doneAt: iso(at(0.6)) });
        ev('request.added', { id: `rq-${i}d`, text: 'נא לכתוב את שם הישיבה הקטנה במלואו.', items: [] }, at(0.3), 'staff', manager);
        ev('request.done', { id: `rq-${i}d` }, at(0.6), 'applicant');
      }
      if (requests.length) set.requests = JSON.stringify(requests);

      // דירוג, החלטה, תנאים
      if (p.grade) {
        Object.assign(set, { grade: p.grade, graded_by: grader, graded_at: iso(at(0.45)) });
        ev('grade.set', { grade: p.grade, from: null }, at(0.45), 'staff', grader);
      }
      if (p.decision) {
        Object.assign(set, { decision: p.decision, decision_note: p.decisionNote || null, decided_by: admin, decided_at: iso(at(0.55)) });
        ev('decision.set', { decision: p.decision, from: null, note: p.decisionNote || '' }, at(0.55));
      }
      if (p.conditions?.length) {
        const list = p.conditions.map((c, n) => ({ id: `c-${i}-${n}`, ...c, doneAt: c.status === 'done' ? iso(at(0.7)) : null, doneBy: c.status === 'done' ? manager : null, fileId: null }));
        set.conditions = JSON.stringify(list);
        for (const c of list) {
          ev('condition.added', { id: c.id, kind: c.kind, text: c.text, blocks: c.blocks }, at(0.55) + 60_000);
          if (c.status === 'done') ev('condition.done', { id: c.id, kind: c.kind, text: c.text }, at(0.7), 'staff', manager);
        }
      }
      // מסלול, המשרד, האיגוד
      if (p.track) set.track = p.track;
      if (p.officeMarked) { Object.assign(set, { office_accepted_at: iso(at(0.62)), office_accepted_by: admin }); ev('office.accepted', { manual: true }, at(0.62)); }
      if (p.unionReported) { Object.assign(set, { union_reported_at: iso(at(0.64)), union_reported_by: manager }); ev('union.reported', {}, at(0.64), 'staff', manager); }
      // הגעה, אסיפה, עיכוב ידני, העברה למסד התלמידים
      if (p.arrived != null) { set.arrived_at = iso(start - p.arrived * DAY); set.arrived_by = manager; ev('arrived', {}, start - p.arrived * DAY, 'staff', manager); }
      if (p.assembly != null) {
        const when = start - p.assembly * DAY;
        Object.assign(set, { assembly_at: iso(when), assembly_by: manager, assembly_phone: person.phone ?? null });
        ev('assembly', {}, when, 'staff', manager);
        if (p.intro) {
          const f = await saveFile(db, { kind: 'intro', applicantId: a.id, filename: `${a.no} טופס היכרות.png`, mime: 'image/png', bytes: demoPhoto(i + 3), createdBy: manager });
          set.intro_file = f.id;
          ev('intro.scanned', { fileId: f.id }, when + 30 * 60_000, 'staff', manager);
        }
      }
      if (p.hold) { Object.assign(set, { hold: true, hold_note: p.hold }); ev('hold.set', { on: true, note: p.hold }, start - 2 * DAY); }
      if (handed) {
        Object.assign(set, { student_id: handed.id, handed_at: iso(start - (p.assembly ?? 1) * DAY + 2 * HOUR), handed_by: admin });
        ev('handover', { studentId: handed.id }, start - (p.assembly ?? 1) * DAY + 2 * HOUR);
      }
      // ממתין לתשובה שלנו, אחראי, תגיות, הערה
      if (p.waiting) Object.assign(set, { waiting_since: iso(start - p.waiting * HOUR), last_in_at: iso(start - p.waiting * HOUR) });
      if (i % 4 === 1 && manager) set.assigned_to = manager; else if (i % 9 === 0 && admin) set.assigned_to = admin;
      if (i % 11 === 3) set.tags = [TAGS[i % TAGS.length]];
      if (i === 5) set.tags = ['אח של תלמיד'];
      if (p.note) { set.note = p.note; ev('note', { text: p.note }, at(0.5), 'staff', manager); }
      if (p.manualStage) { Object.assign(set, { stage: p.manualStage, stage_manual: true }); ev('stage.manual', { stage: p.manualStage, from: 'applied' }, at(0.5), 'staff', manager); }

      const cols = Object.keys(set);
      await db.query(`UPDATE adm_applicants SET ${cols.map((c, n) => `${c} = $${n + 2}`).join(', ')} WHERE id = $1`, [a.id, ...cols.map(c => set[c])]);
      if (events.length) {
        await db.query(`INSERT INTO adm_events (applicant_id, at, actor, user_id, kind, data) VALUES ${events.map((_, n) => `($${n * 6 + 1},$${n * 6 + 2},$${n * 6 + 3},$${n * 6 + 4},$${n * 6 + 5},$${n * 6 + 6})`).join(', ')}`, events.flat());
      }
      await recompute(db, a.id, { now: () => new Date(start) });
      // האירועים שנוצרו עכשיו (פתיחת התיק, שינוי שלב, אישור לשיבוץ) מקבלים את הזמן שבו "קרו"
      const last = Math.max(created, ...events.map(e => Date.parse(e[1])));
      await db.query(`UPDATE adm_events SET at = CASE WHEN kind = 'applicant.created' THEN $2::timestamptz ELSE $3::timestamptz END WHERE applicant_id = $1 AND kind IN ('applicant.created', 'stage.changed', 'placement.approved', 'placement.revoked') AND at >= $4`,
        [a.id, iso(created), iso(last + 1000), iso(start - 60_000)]);
      await db.query('UPDATE adm_applicants SET approved_at = $2 WHERE id = $1 AND approved_at IS NOT NULL', [a.id, iso(last + 1000)]);
      made.push({ id: a.id, person, p });
    } catch (error) { console.error(`admissions seed: applicant ${i}`, error); }
  }

  // המלצות שעוד לא שויכו למועמד: שתיים בלי התאמה, ושתיים עם הצעה שממתינה לבדיקה
  try {
    const noRec = made.filter(m => m.p.q && !m.p.rec && !m.p.decision && !m.p.manualStage);
    const stranger = { ...personOf(77, { days: 3 }, start), firstName: 'אלחנן', lastName: 'ויסברג' };
    const cases = [
      [stranger, null, 'unmatched'],
      noRec[1] && [{ ...noRec[1].person, firstName: noRec[1].person.firstName.split(' ').map(w => w[0]).join('״'), birthDate: undefined }, noRec[1], 'unmatched'],
      noRec[2] && [{ ...noRec[2].person, firstName: NICK[noRec[2].person.firstName] ?? noRec[2].person.firstName.split(' ')[0], birthDate: undefined }, noRec[2], 'pending', 0.71,
        [{ field: 'lastName', kind: 'equal', a: noRec[2].person.lastName, b: noRec[2].person.lastName, weight: 0.3 }, { field: 'firstName', kind: 'close', a: noRec[2].person.firstName, b: NICK[noRec[2].person.firstName] ?? noRec[2].person.firstName.split(' ')[0], weight: 0.2 }, { field: 'yeshiva', kind: 'equal', a: noRec[2].person.yeshivaName, b: noRec[2].person.yeshivaName, weight: 0.1 }]],
      noRec[3] && [{ ...noRec[3].person, birthDate: noRec[3].person.birthDate.slice(0, 8) + String(Math.min(28, Number(noRec[3].person.birthDate.slice(8)) + 1)).padStart(2, '0') }, noRec[3], 'pending', 0.78,
        [{ field: 'lastName', kind: 'equal', a: noRec[3].person.lastName, b: noRec[3].person.lastName, weight: 0.3 }, { field: 'firstName', kind: 'equal', a: noRec[3].person.firstName, b: noRec[3].person.firstName, weight: 0.3 }, { field: 'birthDate', kind: 'close', a: noRec[3].person.birthDate, b: 'יום אחד אחרי', weight: 0.15 }]],
    ].filter(Boolean);
    for (const [n, [who, like, state, score, reasons]] of cases.entries()) {
      const sub = await submit('recommendation', who, { at: start - (n + 1) * DAY, seed: 200 + n, linkState: state });
      if (!sub) break;
      unlinked.push({ submissionId: sub.id, state, likeApplicantId: like?.id ?? null });
      if (state === 'pending' && like) {
        await db.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons) VALUES ('submission', $1, $2, $3, $4) ON CONFLICT DO NOTHING`, [sub.id, like.id, score, JSON.stringify(reasons)]);
      }
    }
  } catch (error) { console.error('admissions seed: unlinked recommendations', error); }

  // מועמד כפול: אותו תלמיד מילא שוב מטלפון אחר, עם שגיאת הקלדה בשם המשפחה (ממתין בתור הכפילויות)
  try {
    const first = made.find(m => m.p.q === 1 && !m.p.rec && m.p.days <= 2);
    if (first) {
      const ln = first.person.lastName;
      const twin = { ...first.person, i: 61, lastName: ln.includes('ט') ? ln.replace('ט', 'ת') : ln.includes('ו') ? ln.replace('ו', 'וו') : ln.replace(/(.)$/, 'י$1'), phone: first.person.phone ? first.person.phone.slice(0, -1) + String((Number(first.person.phone.slice(-1)) + 1) % 10) : undefined, created: start - 5 * HOUR };
      const a = await createApplicant(db, { season, ident: identOf(twin), source: 'submission', actor: 'applicant' });
      const sub = await submit('applicant', twin, { applicantId: a.id, at: start - 5 * HOUR, seed: 300 });
      await db.query('UPDATE adm_applicants SET created_at = $2 WHERE id = $1', [a.id, iso(start - 5 * HOUR)]);
      if (sub) await db.query(`INSERT INTO adm_events (applicant_id, at, actor, kind, data) VALUES ($1, $2, 'applicant', 'submission.linked', $3)`, [a.id, iso(start - 5 * HOUR), JSON.stringify({ submissionId: sub.id, state: 'auto', formKind: 'applicant', formTitle: sub.title })]);
      await recompute(db, a.id, { now: () => new Date(start) });
      await db.query(`UPDATE adm_events SET at = $2 WHERE applicant_id = $1 AND kind IN ('applicant.created', 'stage.changed')`, [a.id, iso(start - 5 * HOUR)]);
      await db.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons) VALUES ('duplicate', $1, $2, 0.82, $3) ON CONFLICT DO NOTHING`, [a.id, first.id, JSON.stringify([
        { field: 'birthDate', kind: 'equal', a: first.person.birthDate, b: twin.birthDate, weight: 0.35 }, { field: 'firstName', kind: 'equal', a: first.person.firstName, b: twin.firstName, weight: 0.2 },
        { field: 'lastName', kind: 'close', a: first.person.lastName, b: twin.lastName, weight: 0.12 }, { field: 'phone', kind: 'close', a: first.person.phone ?? '', b: twin.phone ?? '', weight: 0.1 },
        { field: 'fatherEmail', kind: 'equal', a: first.person.fatherEmail, b: twin.fatherEmail, weight: 0.1 }])]);
    }
  } catch (error) { console.error('admissions seed: duplicate applicant', error); }
  return unlinked;
}

/**
 * זריעת נתוני ההדגמה של קבלת התלמידים. בטוח לקריאה חוזרת (לא זורע פעמיים), ואינו זורק שגיאה.
 * @param {{ now?: Date }} options now: "עכשיו" של הזריעה (ההמתנות והתאריכים מחושבים ממנו אחורה)
 * @returns {Promise<{ applicants: object[], unlinked: { submissionId, state, likeApplicantId }[] }>}
 */
export async function seedAdmissions(db, cipher, { now = new Date() } = {}) {
  let unlinked = [];
  let season = '5788';
  const all = async () => (await db.query('SELECT * FROM adm_applicants WHERE season = $1 ORDER BY no', [season])).rows.map(applicantOut);
  try {
    await ensureDefaultForms(db, { publish: true });
    const settings = await admSettings(db);
    season = settings.season;
    const have = (await db.query('SELECT count(*)::int AS n FROM adm_applicants')).rows[0].n;
    if (!have) unlinked = await seedBase(db, cipher, { settings, start: now.getTime() });
  } catch (error) { console.error('admissions seed', error); }

  let applicants = [];
  try { applicants = await all(); } catch (error) { console.error('admissions seed', error); }
  let ran = false;
  for (const part of OTHER_PARTS) {
    try {
      const m = await import(`./adm-${part}.mjs`);
      if (typeof m.seedDemo !== 'function') continue;
      await m.seedDemo(db, cipher, { applicants, season, now, unlinked });
      ran = true;
    } catch (error) { console.error(`admissions seed: ${part}`, error); }
  }
  if (ran) {
    // חלקים אחרים הוסיפו רשומות (למשל מהמשרד הגשמי): "מה חסר" והשלב מחושבים שוב
    for (const a of applicants) { try { await recompute(db, a.id, { now: () => now }); } catch (error) { console.error('admissions seed: recompute', a.id, error.message); } }
    try { applicants = await all(); } catch { /* נשארים עם הרשימה הקודמת */ }
  }
  return { applicants, unlinked };
}
