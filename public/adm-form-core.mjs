// קבלת תלמידים: מבנה הטפסים (שאלון למועמד, המלצה לראש ישיבה) והכללים שלהם. בלי DOM ובלי מסד:
// אותו קובץ משמש את האתר הציבורי, את בונה השאלות, את השרת (בדיקת תשובות) ואת ההתאמה בין טפסים.
//
// הגדרת טופס:
//   { intro: { title, text }, done: { title, text }, items: [ Item, ... ] }
// Item:
//   { id, type, label, help?, required?, off?,
//     options?: [{ id, label }], allowOther?,                 // choice, select, multi
//     rows?: [{ id, label }], scale?: [{ id, label }],        // grid: בכל שורה בוחרים ערך אחד מהסולם
//     role?,                                                   // איזה פרט מזהה השדה הזה (ROLES)
//     showIf?: { item, op: 'is' | 'not' | 'filled', value? }, // שאלה מותנית: מוצגת רק לפי תשובה לשאלה קודמת
//     sensitive?,                                              // תשובה רגישה: נשמרת מוצפנת, ומוצגת רק למורשים
//     maxLength?, min?, max?, placeholder?, half?,             // half: חצי רוחב (שתי שאלות בשורה במסך רחב)
//     accept?: 'image' | 'pdf' | 'any', maxFiles? }            // file, photo
// מזהה של שאלה (id) קבוע ואינו ממוחזר: התשובות נשמרות לפיו, גם כשמשנים את נוסח השאלה.
//
// תשובות: { [itemId]: value }
//   text, longtext: מחרוזת · number: מספר · choice, select: מזהה אפשרות או 'other:טקסט' · multi: מערך כזה
//   grid: { [rowId]: scaleId } · date: 'YYYY-MM-DD' · phone: E.164 · email: אותיות קטנות · file, photo: מערך מזהי קבצים · consent: true
import { intlPhone, formatPhone } from './phones.mjs';

export const ITEM_TYPES = [
  { key: 'section', label: 'עמוד חדש (כותרת)', input: false, hint: 'מתחיל עמוד חדש בטופס, עם כותרת והסבר' },
  { key: 'info', label: 'טקסט הסבר', input: false, hint: 'פסקה שמוצגת בין השאלות' },
  { key: 'text', label: 'תשובה קצרה', input: true },
  { key: 'longtext', label: 'תשובה ארוכה', input: true },
  { key: 'number', label: 'מספר', input: true },
  { key: 'choice', label: 'בחירה אחת (שאלה אמריקאית)', input: true, options: true },
  { key: 'select', label: 'בחירה מרשימה נפתחת', input: true, options: true },
  { key: 'multi', label: 'תיבות סימון (כמה תשובות)', input: true, options: true },
  { key: 'grid', label: 'טבלת דירוג (שורות וסולם)', input: true },
  { key: 'date', label: 'תאריך (לועזי, עם התאריך העברי לצידו)', input: true },
  { key: 'phone', label: 'מספר טלפון', input: true, contact: 'phone' },
  { key: 'email', label: 'כתובת מייל', input: true, contact: 'email' },
  { key: 'photo', label: 'תמונה', input: true, upload: true },
  { key: 'file', label: 'קובץ', input: true, upload: true },
  { key: 'consent', label: 'אישור בסימון ("קראתי ואני מסכים")', input: true },
];
const TYPE = Object.fromEntries(ITEM_TYPES.map(t => [t.key, t]));
export const typeOf = item => TYPE[item?.type] ?? null;
export const isInput = item => !!typeOf(item)?.input;
/**
 * Round 22: may a form be verified by phone. One box ("טלפון") in the form's settings; a form saved before it, with sms or
 * whatsapp (or both) in its channels, allows a phone too. How the code goes to a phone is the one switch "קודי אימות גם בוואטסאפ".
 */
export const phoneAllowed = channels => Array.isArray(channels) && (channels.includes('sms') || channels.includes('whatsapp'));

/**
 * תפקידי שדות: לפיהם המערכת יודעת מהו השם, תאריך הלידה, הטלפון וכו', כדי להתאים בין טפסים ולפתוח תיק מועמד.
 * who: 'student' = פרטי התלמיד (בשני הטפסים) · 'recommender' = פרטי הממליץ (בטופס ההמלצה)
 */
export const ROLES = [
  { key: 'firstName', label: 'שם פרטי של התלמיד', who: 'student', types: ['text'] },
  { key: 'lastName', label: 'שם משפחה של התלמיד', who: 'student', types: ['text'] },
  { key: 'nickname', label: 'כינוי', who: 'student', types: ['text'] },
  { key: 'birthDate', label: 'תאריך לידה', who: 'student', types: ['date'] },
  { key: 'phone', label: 'טלפון של התלמיד', who: 'student', types: ['phone'] },
  { key: 'email', label: 'מייל של התלמיד', who: 'student', types: ['email'] },
  { key: 'fatherName', label: 'שם האב', who: 'student', types: ['text'] },
  { key: 'motherName', label: 'שם האם', who: 'student', types: ['text'] },
  { key: 'fatherPhone', label: 'טלפון של האב', who: 'student', types: ['phone'] },
  { key: 'motherPhone', label: 'טלפון של האם', who: 'student', types: ['phone'] },
  { key: 'fatherEmail', label: 'מייל של האב', who: 'student', types: ['email'] },
  { key: 'motherEmail', label: 'מייל של האם', who: 'student', types: ['email'] },
  { key: 'city', label: 'עיר מגורים', who: 'student', types: ['text'] },
  { key: 'country', label: 'מדינה', who: 'student', types: ['text', 'select', 'choice'] },
  { key: 'yeshiva', label: 'הישיבה הגדולה שבה למד', who: 'student', types: ['text', 'select', 'choice'] },
  { key: 'yeshivaKetana', label: 'הישיבה הקטנה שבה למד', who: 'student', types: ['text', 'longtext'] },
  { key: 'friends', label: 'חברים', who: 'student', types: ['text', 'longtext'] },
  { key: 'photo', label: 'תמונה של התלמיד', who: 'student', types: ['photo'] },
  { key: 'recName', label: 'שם הממליץ', who: 'recommender', types: ['text'] },
  { key: 'recRole', label: 'תפקיד הממליץ', who: 'recommender', types: ['text', 'select', 'choice'] },
  { key: 'recYeshiva', label: 'הישיבה של הממליץ', who: 'recommender', types: ['text', 'select', 'choice'] },
  { key: 'recPhone', label: 'טלפון של הממליץ', who: 'recommender', types: ['phone'] },
  { key: 'recEmail', label: 'מייל של הממליץ', who: 'recommender', types: ['email'] },
];
export const roleLabel = key => ROLES.find(r => r.key === key)?.label ?? '';

export const LIMITS = { items: 200, options: 60, rows: 30, label: 400, help: 1200, text: 300, longtext: 6000, files: 5 };
const OTHER = 'other:';
export const isOther = v => typeof v === 'string' && v.startsWith(OTHER);
export const otherText = v => (isOther(v) ? v.slice(OTHER.length) : '');
export const validEmail = v => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(String(v ?? '')) && String(v).length <= 254;
const str = v => (v == null ? '' : String(v));
/** תווים בלתי נראים שמגיעים מהעתקה או ממקלדת עברית (סימני כיוון, רווח ברוחב אפס): נראים תקינים על המסך ושוברים מייל או טלפון */
const INVISIBLE = /[\u0000\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
export const stripInvisible = v => str(v).replace(INVISIBLE, '');
const clip = (v, n) => stripInvisible(v).trim().slice(0, n);
const isIsoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(str(v)) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

const MAIL_DOMAINS = ['gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'walla.co.il', 'walla.com', '012.net.il', 'bezeqint.net', 'netvision.net.il', 'aol.com', 'live.com', 'me.com', 'chabad.org'];
function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}
/**
 * כתובת מייל שנראית כמו שגיאת הקלדה בשם של ספק מוכר (gmial.com, gmail.con, gmail בלי סיומת): מחזיר את הכתובת המתוקנת להצעה
 * ("האם התכוונת ל…?"), או null כשאין מה להציע. רק הצעה: המשתמש מחליט.
 */
export function emailSuggestion(value) {
  const e = stripInvisible(value).replace(/\s+/g, '').toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1 || at === e.length - 1) return null;
  const local = e.slice(0, at);
  const domain = e.slice(at + 1).replace(/,/g, '.');
  if (MAIL_DOMAINS.includes(domain)) return domain === e.slice(at + 1) ? null : `${local}@${domain}`;
  let best = null;
  for (const known of MAIL_DOMAINS) {
    const d = editDistance(domain, known);
    if (d > 0 && d <= 2 && (!best || d < best.d)) best = { d, known };
  }
  // "gmail" בלי סיומת, או עם סיומת חלקית
  if (!best && /^(gmail|hotmail|outlook|yahoo|icloud)(\.c?o?)?$/.test(domain)) best = { d: 1, known: `${domain.split('.')[0]}.com` };
  return best ? `${local}@${best.known}` : null;
}

/** השאלות שיש להן תשובה (בלי כותרות וטקסטי הסבר, ובלי שאלות כבויות) */
export const inputItems = def => (def?.items ?? []).filter(i => isInput(i) && !i.off);
export const itemById = (def, id) => (def?.items ?? []).find(i => i.id === id) ?? null;
export const contactItems = def => inputItems(def).filter(i => typeOf(i)?.contact);

/** חלוקה לעמודים: כל פריט מסוג section פותח עמוד חדש */
export function pagesOf(def) {
  const pages = [];
  let page = null;
  for (const item of def?.items ?? []) {
    if (item.off) continue;
    if (item.type === 'section') { page = { id: item.id, title: item.label ?? '', text: item.help ?? '', items: [] }; pages.push(page); continue; }
    if (!page) { page = { id: 'p0', title: '', text: '', items: [] }; pages.push(page); }     // שאלות לפני הכותרת הראשונה: עמוד בלי כותרת
    page.items.push(item);
  }
  return pages.length ? pages : [{ id: 'p0', title: '', text: '', items: [] }];
}

/** האם תשובה ריקה */
export function isEmpty(item, value) {
  if (value == null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (item?.type === 'grid') return !value || typeof value !== 'object' || Object.keys(value).length === 0;
  if (item?.type === 'consent') return value !== true;
  return false;
}

/** שאלה מותנית: האם היא מוצגת עכשיו, לפי התשובות */
export function isVisible(item, answers, def) {
  if (item.off) return false;
  const c = item.showIf;
  if (!c || !c.item) return true;
  const src = itemById(def, c.item);
  if (!src || !isVisible(src, answers, def)) return false;
  const v = answers?.[c.item];
  if (c.op === 'filled') return !isEmpty(src, v);
  const wanted = Array.isArray(c.value) ? c.value : [c.value];
  const got = Array.isArray(v) ? v : v == null ? [] : [v];
  const hit = got.some(x => wanted.includes(isOther(x) ? 'other' : x)) || (src.type === 'consent' && wanted.includes(v === true ? 'yes' : 'no'));
  return c.op === 'not' ? !hit : hit;
}
export const visibleItems = (def, answers) => inputItems(def).filter(i => isVisible(i, answers, def));

/**
 * ניקוי ובדיקה של תשובה אחת. מחזיר { value } (undefined = ריק) או { error } בעברית.
 * fileOk: בשרת, פונקציה שבודקת שמזהה קובץ שייך לטופס הזה.
 */
export function cleanAnswer(item, raw, { fileOk = () => true } = {}) {
  const t = item.type;
  const optionIds = new Set((item.options ?? []).map(o => o.id));
  const oneOption = v => {
    const s = str(v);
    if (optionIds.has(s)) return s;
    if (item.allowOther && isOther(s)) { const text = clip(otherText(s), LIMITS.text); return text ? OTHER + text : undefined; }
    return null;
  };
  if (raw == null || raw === '') return { value: undefined };
  if (t === 'text' || t === 'longtext') {
    const max = Math.min(item.maxLength || LIMITS[t], LIMITS[t]);
    const s = t === 'text' ? clip(raw, max).replace(/\s+/g, ' ') : clip(raw, max);
    return { value: s || undefined };
  }
  if (t === 'number') {
    const n = Number(str(raw).replace(',', '.'));
    if (!Number.isFinite(n)) return { error: 'צריך לכתוב מספר' };
    if (item.min != null && n < item.min) return { error: `המספר הקטן ביותר האפשרי: ${item.min}` };
    if (item.max != null && n > item.max) return { error: `המספר הגדול ביותר האפשרי: ${item.max}` };
    return { value: n };
  }
  if (t === 'choice' || t === 'select') {
    const v = oneOption(raw);
    return v === null ? { error: 'צריך לבחור אחת מהאפשרויות' } : { value: v };
  }
  if (t === 'multi') {
    if (!Array.isArray(raw)) return { error: 'צריך לסמן מתוך האפשרויות' };
    const out = [];
    for (const x of raw.slice(0, LIMITS.options + 1)) { const v = oneOption(x); if (v === null) return { error: 'צריך לסמן מתוך האפשרויות' }; if (v !== undefined && !out.includes(v)) out.push(v); }
    return { value: out.length ? out : undefined };
  }
  if (t === 'grid') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'צריך לבחור ערך בכל שורה' };
    const rows = new Set((item.rows ?? []).map(r => r.id));
    const scale = new Set((item.scale ?? []).map(s => s.id));
    const out = {};
    for (const [k, v] of Object.entries(raw)) { if (rows.has(k) && scale.has(str(v))) out[k] = str(v); }
    return { value: Object.keys(out).length ? out : undefined };
  }
  if (t === 'date') {
    if (!isIsoDate(raw)) return { error: 'תאריך לא תקין' };
    if (item.role === 'birthDate') {
      const year = Number(str(raw).slice(0, 4));
      const now = new Date().getUTCFullYear();
      if (year < now - 60 || year > now - 10) return { error: 'תאריך הלידה לא נראה נכון. בדוק את השנה.' };
    }
    return { value: str(raw) };
  }
  if (t === 'phone') {
    const p = intlPhone(stripInvisible(raw));
    return p ? { value: p } : { error: 'מספר הטלפון לא תקין. מספר מחוץ לארה״ב ולישראל כותבים עם קידומת המדינה, למשל ‎+44…' };
  }
  if (t === 'email') {
    const e = stripInvisible(raw).replace(/\s+/g, '').toLowerCase();
    return validEmail(e) ? { value: e } : { error: 'כתובת המייל לא תקינה' };
  }
  if (t === 'photo' || t === 'file') {
    const list = (Array.isArray(raw) ? raw : [raw]).map(str).filter(Boolean);
    const max = Math.min(item.maxFiles || (t === 'photo' ? 1 : 3), LIMITS.files);
    if (list.length > max) return { error: max === 1 ? 'אפשר לצרף קובץ אחד' : `אפשר לצרף עד ${max} קבצים` };
    if (!list.every(id => /^[\w-]{6,40}$/.test(id) && fileOk(id))) return { error: 'הקובץ לא נמצא. נסה להעלות אותו שוב.' };
    return { value: list.length ? list : undefined };
  }
  if (t === 'consent') return { value: raw === true ? true : undefined };
  return { value: undefined };
}

/**
 * בדיקת כל התשובות מול ההגדרה.
 * partial: טיוטה (שמירה באמצע): שאלות חובה שלא נענו אינן שגיאה, רק מוחזרות ב־missing.
 * @returns {{ answers: object, errors: Record<string, string>, missing: string[] }} answers: רק התשובות התקינות של שאלות שמוצגות
 */
export function validateAnswers(def, raw, { partial = false, fileOk } = {}) {
  const answers = {};
  const errors = {};
  const missing = [];
  // שני מעברים: התנאים של שאלות מותנות נבדקים מול התשובות הנקיות
  for (const item of inputItems(def)) {
    const r = cleanAnswer(item, raw?.[item.id], { fileOk });
    if (r.error) errors[item.id] = r.error; else if (r.value !== undefined) answers[item.id] = r.value;
  }
  for (const item of inputItems(def)) {
    if (!isVisible(item, answers, def)) { delete answers[item.id]; delete errors[item.id]; continue; }
    if (item.type === 'grid' && item.required && !errors[item.id]) {
      const got = answers[item.id] ?? {};
      if ((item.rows ?? []).some(r => !got[r.id])) { missing.push(item.id); if (!partial) errors[item.id] = 'צריך לבחור ערך בכל שורה'; }
      continue;
    }
    if (item.required && isEmpty(item, answers[item.id]) && !errors[item.id]) {
      missing.push(item.id);
      if (!partial) errors[item.id] = item.type === 'consent' ? 'צריך לסמן כדי להמשיך' : 'שאלת חובה';
    }
  }
  return { answers, errors, missing };
}

/**
 * הפרטים המזהים שבטופס, לפי תפקידי השדות. מנורמלים, לשימוש בהתאמה ובפתיחת תיק.
 * @returns {{ firstName?, lastName?, nickname?, birthDate?, phone?, email?, fatherName?, motherName?, fatherPhone?, motherPhone?,
 *   fatherEmail?, motherEmail?, city?, country?, yeshiva?, yeshivaKetana?, friends?, photo?, recName?, recRole?, recYeshiva?, recPhone?, recEmail?,
 *   phones: string[], emails: string[] }} phones / emails: כל הטלפונים והמיילים של התלמיד והוריו (לא של הממליץ)
 */
export function extractIdent(def, answers) {
  const out = { phones: [], emails: [] };
  for (const item of inputItems(def)) {
    if (!item.role) continue;
    const v = answers?.[item.id];
    if (isEmpty(item, v)) continue;
    const role = ROLES.find(r => r.key === item.role);
    if (!role) continue;
    const text = item.type === 'photo' ? v[0] : ['choice', 'select'].includes(item.type) ? answerText(item, v) : v;
    out[item.role] ??= text;
    if (role.who === 'student' && item.type === 'phone' && !out.phones.includes(v)) out.phones.push(v);
    if (role.who === 'student' && item.type === 'email' && !out.emails.includes(v)) out.emails.push(v);
  }
  return out;
}

/** תשובה כטקסט לתצוגה, לייצוא ולהשוואה */
export function answerText(item, value) {
  if (isEmpty(item, value)) return '';
  const label = v => (isOther(v) ? otherText(v) : (item.options ?? []).find(o => o.id === v)?.label ?? str(v));
  switch (item.type) {
    case 'choice': case 'select': return label(value);
    case 'multi': return value.map(label).join(', ');
    case 'grid': return (item.rows ?? []).filter(r => value[r.id]).map(r => `${r.label}: ${(item.scale ?? []).find(s => s.id === value[r.id])?.label ?? value[r.id]}`).join(' · ');
    case 'phone': return formatPhone(value);
    case 'consent': return 'אושר';
    case 'photo': case 'file': return value.length === 1 ? 'קובץ מצורף' : `${value.length} קבצים מצורפים`;
    default: return str(value);
  }
}

/**
 * כל הטופס כרשימה לתצוגה: [{ id, type, label, section, text, value, sensitive, role, empty }]. כולל שאלות שלא נענו (empty: true).
 */
export function describeAnswers(def, answers, { onlyAnswered = false } = {}) {
  const out = [];
  let section = '';
  for (const item of def?.items ?? []) {
    if (item.type === 'section') { section = item.label ?? ''; continue; }
    if (!isInput(item) || item.off) continue;
    const value = answers?.[item.id];
    const empty = isEmpty(item, value);
    if (empty && (onlyAnswered || !isVisible(item, answers ?? {}, def))) continue;
    out.push({ id: item.id, type: item.type, label: item.label ?? '', section, text: answerText(item, value), value: value ?? null, sensitive: !!item.sensitive, role: item.role ?? null, empty });
  }
  return out;
}

/** מזהה חדש לשאלה: לא חוזר על מזהה שכבר היה בטופס (גם של שאלה שנמחקה: used = כל המזהים שהיו אי פעם) */
export function newItemId(def, used = []) {
  const taken = new Set([...(def?.items ?? []).map(i => i.id), ...used]);
  let n = taken.size + 1;
  while (taken.has(`q${n}`)) n++;
  return `q${n}`;
}
export function newOptionId(list = []) {
  const taken = new Set(list.map(o => o.id));
  let n = list.length + 1;
  while (taken.has(`o${n}`)) n++;
  return `o${n}`;
}

/**
 * בדיקה וניקוי של הגדרת טופס שנשמרת מבונה השאלות. זורק Error עם status 400 והסבר בעברית כשההגדרה לא תקינה.
 */
export function cleanDefinition(input) {
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
  const items = Array.isArray(input?.items) ? input.items : fail('הטופס ריק');
  if (items.length > LIMITS.items) fail(`אפשר עד ${LIMITS.items} פריטים בטופס`);
  const seen = new Set();
  const out = [];
  const pairs = (list, max, what) => {
    if (!Array.isArray(list) || !list.length) fail(`חסרות ${what}`);
    if (list.length > max) fail(`יותר מדי ${what}`);
    const ids = new Set();
    return list.map(o => {
      const id = clip(o?.id, 24);
      const label = clip(o?.label, LIMITS.text);
      if (!/^[\w-]{1,24}$/.test(id) || ids.has(id)) fail('מזהה אפשרות לא תקין או כפול');
      if (!label) fail(`יש ${what} בלי נוסח`);
      ids.add(id);
      return { id, label };
    });
  };
  for (const raw of items) {
    const type = typeOf(raw);
    if (!type) fail('סוג שאלה לא מוכר');
    const id = clip(raw.id, 24);
    if (!/^[\w-]{1,24}$/.test(id) || seen.has(id)) fail('מזהה שאלה לא תקין או כפול');
    seen.add(id);
    const label = clip(raw.label, LIMITS.label);
    if (!label && raw.type !== 'info') fail('יש שאלה או כותרת בלי נוסח');
    const item = { id, type: raw.type, label };
    const help = clip(raw.help, LIMITS.help);
    if (help) item.help = help;
    if (raw.off) item.off = true;
    if (type.input) {
      if (raw.required) item.required = true;
      if (raw.sensitive) item.sensitive = true;
      if (raw.half) item.half = true;
      const placeholder = clip(raw.placeholder, 120);
      if (placeholder) item.placeholder = placeholder;
      if (raw.role) {
        const role = ROLES.find(r => r.key === raw.role);
        if (!role || !role.types.includes(raw.type)) fail(`התפקיד "${roleLabel(raw.role) || raw.role}" לא מתאים לסוג השאלה "${label}"`);
        item.role = raw.role;
      }
      if (type.options) { item.options = pairs(raw.options, LIMITS.options, 'אפשרויות'); if (raw.allowOther) item.allowOther = true; }
      if (raw.type === 'grid') { item.rows = pairs(raw.rows, LIMITS.rows, 'שורות'); item.scale = pairs(raw.scale, 12, 'ערכים בסולם'); }
      if (raw.type === 'text' || raw.type === 'longtext') { const n = Number(raw.maxLength); if (Number.isInteger(n) && n > 0) item.maxLength = Math.min(n, LIMITS[raw.type]); }
      if (raw.type === 'number') { for (const k of ['min', 'max']) { if (raw[k] != null && raw[k] !== '' && Number.isFinite(Number(raw[k]))) item[k] = Number(raw[k]); } }
      if (type.upload) {
        item.accept = raw.type === 'photo' ? 'image' : ['image', 'pdf', 'any'].includes(raw.accept) ? raw.accept : 'any';
        const n = Number(raw.maxFiles);
        item.maxFiles = raw.type === 'photo' ? 1 : Number.isInteger(n) && n > 0 ? Math.min(n, LIMITS.files) : 1;
      }
      if (raw.showIf?.item) {
        const src = out.find(i => i.id === raw.showIf.item);
        if (!src || !isInput(src)) fail(`התנאי של "${label}" מפנה לשאלה שלא נמצאת לפניה בטופס`);
        const op = ['is', 'not', 'filled'].includes(raw.showIf.op) ? raw.showIf.op : 'is';
        const cond = { item: src.id, op };
        if (op !== 'filled') {
          const values = (Array.isArray(raw.showIf.value) ? raw.showIf.value : [raw.showIf.value]).map(v => clip(v, 24)).filter(Boolean);
          if (!values.length) fail(`בתנאי של "${label}" לא נבחרה תשובה`);
          cond.value = values;
        }
        item.showIf = cond;
      }
    }
    out.push(item);
  }
  const roles = out.filter(i => i.role && !i.off).map(i => i.role);
  const dup = roles.find((r, i) => roles.indexOf(r) !== i);
  if (dup) fail(`התפקיד "${roleLabel(dup)}" מוגדר ליותר משאלה אחת`);
  const text = (o, n) => ({ title: clip(o?.title, 200), text: clip(o?.text, n) });
  return { intro: text(input.intro, 4000), done: text(input.done, 2000), items: out };
}
