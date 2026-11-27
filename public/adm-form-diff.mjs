// קבלת תלמידים: השוואה בין שתי הגדרות של טופס ("מה ישתנה בפרסום"), ובדיקות לפני שמירה. בלי DOM ובלי מסד:
// אותו קובץ משמש את בונה השאלות (הסיכום שמוצג לפני פרסום) ואת השרת (אותו סיכום ביומן, והכללים ששומרים על טופס שכבר פורסם).
import { ITEM_TYPES, ROLES, typeOf, isInput, roleLabel, itemById } from './adm-form-core.mjs';

/** JSON עם מפתחות ממוינים: שתי הגדרות זהות נותנות אותה מחרוזת גם אם סדר המפתחות שונה (jsonb במסד משנה את הסדר) */
export const stable = v => JSON.stringify(v ?? null, (k, val) => (val && typeof val === 'object' && !Array.isArray(val)
  ? Object.fromEntries(Object.keys(val).sort().map(key => [key, val[key]])) : val));
export const sameDefinition = (a, b) => stable(a) === stable(b);

export const typeLabel = type => ITEM_TYPES.find(t => t.key === type)?.label ?? type;
/** שם קצר של סוג השאלה, לתוויות */
const SHORT = { section: 'עמוד', info: 'טקסט הסבר', text: 'תשובה קצרה', longtext: 'תשובה ארוכה', number: 'מספר', choice: 'בחירה אחת', select: 'רשימה נפתחת',
  multi: 'תיבות סימון', grid: 'טבלת דירוג', date: 'תאריך', phone: 'טלפון', email: 'מייל', photo: 'תמונה', file: 'קובץ', consent: 'אישור בסימון' };
export const typeShort = type => SHORT[type] ?? type;

/** סוגים שאפשר להחליף ביניהם גם אחרי פרסום: התשובות נשמרות באותה צורה */
const COMPATIBLE = [['text', 'longtext'], ['choice', 'select']];
export const typesCompatible = (a, b) => a === b || COMPATIBLE.some(g => g.includes(a) && g.includes(b));
/** הסוגים שאפשר לבחור לשאלה שכבר פורסמה */
export const typesFor = publishedType => (publishedType ? ITEM_TYPES.filter(t => typesCompatible(t.key, publishedType)) : ITEM_TYPES);

const short = (s, n = 60) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** איך קוראים לפריט ברשימות ובהודעות: הנוסח שלו, ואם אין (טקסט הסבר בלי כותרת) תחילת הטקסט */
export const itemTitle = item => short(item?.label || item?.help || '', 80) || '(בלי נוסח)';

function listChange(before = [], after = [], what) {
  const out = [];
  const a = new Map(before.map(o => [o.id, o.label]));
  const b = new Map(after.map(o => [o.id, o.label]));
  const added = after.filter(o => !a.has(o.id)).map(o => o.label);
  const removed = before.filter(o => !b.has(o.id)).map(o => o.label);
  const renamed = after.filter(o => a.has(o.id) && a.get(o.id) !== o.label).map(o => `"${short(a.get(o.id), 30)}" ← "${short(o.label, 30)}"`);
  if (added.length) out.push(`${what}: נוספו ${added.map(x => `"${short(x, 30)}"`).join(', ')}`);
  if (removed.length) out.push(`${what}: הוסרו ${removed.map(x => `"${short(x, 30)}"`).join(', ')}`);
  if (renamed.length) out.push(`${what}: שונה הנוסח ${renamed.join(', ')}`);
  if (!out.length) {
    const sameOrder = before.map(o => o.id).join('|') === after.map(o => o.id).join('|');
    if (!sameOrder) out.push(`${what}: שונה הסדר`);
  }
  return out;
}

/** במה שונה פריט אחד בין שתי גרסאות: רשימת משפטים קצרים בעברית */
export function itemChanges(a, b) {
  const what = [];
  if (a.type !== b.type) what.push(`הסוג: ${typeShort(a.type)} ← ${typeShort(b.type)}`);
  if ((a.label ?? '') !== (b.label ?? '')) what.push(a.label && b.label ? `הנוסח: "${short(a.label)}" ← "${short(b.label)}"` : 'הנוסח');
  if ((a.help ?? '') !== (b.help ?? '')) what.push(b.type === 'info' ? 'הטקסט' : !a.help ? 'נוסף הסבר' : !b.help ? 'הוסר ההסבר' : 'ההסבר');
  if (!!a.off !== !!b.off) what.push(b.off ? 'כובתה: לא תוצג בטופס' : 'הודלקה: תוצג בטופס');
  if (!!a.required !== !!b.required) what.push(b.required ? 'נהייתה שאלת חובה' : 'כבר לא שאלת חובה');
  if (!!a.sensitive !== !!b.sensitive) what.push(b.sensitive ? 'סומנה כתשובה רגישה' : 'כבר לא מסומנת רגישה');
  if ((a.role ?? '') !== (b.role ?? '')) what.push(b.role ? `המערכת תקרא ממנה: ${roleLabel(b.role)}` : `המערכת כבר לא קוראת ממנה: ${roleLabel(a.role)}`);
  if (stable(a.options) !== stable(b.options)) what.push(...listChange(a.options, b.options, 'האפשרויות'));
  if (!!a.allowOther !== !!b.allowOther) what.push(b.allowOther ? 'נוספה האפשרות "אחר"' : 'הוסרה האפשרות "אחר"');
  if (stable(a.rows) !== stable(b.rows)) what.push(...listChange(a.rows, b.rows, 'השורות'));
  if (stable(a.scale) !== stable(b.scale)) what.push(...listChange(a.scale, b.scale, 'הסולם'));
  if (stable(a.showIf) !== stable(b.showIf)) what.push(!a.showIf ? 'נוסף תנאי להצגה' : !b.showIf ? 'הוסר התנאי להצגה' : 'שונה התנאי להצגה');
  const rest = ['half', 'placeholder', 'maxLength', 'min', 'max', 'accept', 'maxFiles'].filter(k => stable(a[k]) !== stable(b[k]));
  if (rest.length) what.push(rest.includes('half') && rest.length === 1 ? 'הרוחב' : 'הגדרות התצוגה');
  return what;
}

/**
 * מה השתנה בין הגרסה המפורסמת (before, או null כשעוד לא פורסם) לטיוטה (after).
 * @returns {{ first: boolean, added: object[], removed: object[], changed: { id, type, label, what: string[] }[], moved: boolean, texts: string[], total: number, lines: string[] }}
 *   added / removed: { id, type, label, required, off } · texts: 'הפתיח' / 'הודעת הסיום' · total: מספר השינויים · lines: הסיכום כמשפטים (ליומן)
 */
export function diffDefinitions(before, after) {
  const out = { first: !before, added: [], removed: [], changed: [], moved: false, texts: [], total: 0, lines: [] };
  const brief = i => ({ id: i.id, type: i.type, label: itemTitle(i), required: !!i.required, off: !!i.off });
  const a = before?.items ?? [];
  const b = after?.items ?? [];
  const inA = new Map(a.map(i => [i.id, i]));
  const inB = new Map(b.map(i => [i.id, i]));
  for (const item of b) {
    const old = inA.get(item.id);
    if (!old) { out.added.push(brief(item)); continue; }
    const what = itemChanges(old, item);
    if (what.length) out.changed.push({ id: item.id, type: item.type, label: itemTitle(item), what });
  }
  for (const item of a) if (!inB.has(item.id)) out.removed.push(brief(item));
  const orderA = a.filter(i => inB.has(i.id)).map(i => i.id).join('|');
  const orderB = b.filter(i => inA.has(i.id)).map(i => i.id).join('|');
  out.moved = !out.first && orderA !== orderB;
  if (!out.first) {
    if (stable(before.intro) !== stable(after?.intro)) out.texts.push('הפתיח');
    if (stable(before.done) !== stable(after?.done)) out.texts.push('הודעת הסיום');
  }
  out.total = out.added.length + out.removed.length + out.changed.length + out.texts.length + (out.moved ? 1 : 0);
  if (out.first) out.lines.push(`פרסום ראשון: ${b.filter(isInput).filter(i => !i.off).length} שאלות`);
  else {
    if (out.added.length) out.lines.push(`נוספו ${out.added.length}: ${out.added.map(i => i.label).join(' · ')}`);
    if (out.removed.length) out.lines.push(`הוסרו ${out.removed.length}: ${out.removed.map(i => i.label).join(' · ')}`);
    for (const c of out.changed) out.lines.push(`"${c.label}": ${c.what.join('; ')}`);
    if (out.moved) out.lines.push('שונה סדר השאלות');
    if (out.texts.length) out.lines.push(`שונו: ${out.texts.join(', ')}`);
  }
  return out;
}

/** כל המזהים שבהגדרה: של הפריטים, ושל האפשרויות / השורות / ערכי הסולם של כל פריט. used: מאגר קיים שאליו מוסיפים. */
export function collectIds(def, used = { items: [], subs: {} }) {
  const items = new Set(used.items ?? []);
  const subs = Object.fromEntries(Object.entries(used.subs ?? {}).map(([k, v]) => [k, new Set(v)]));
  for (const item of def?.items ?? []) {
    items.add(item.id);
    const mine = [...(item.options ?? []), ...(item.rows ?? []), ...(item.scale ?? [])].map(o => o.id);
    if (mine.length) { subs[item.id] ??= new Set(); for (const id of mine) subs[item.id].add(id); }
  }
  return { items: [...items], subs: Object.fromEntries(Object.entries(subs).map(([k, v]) => [k, [...v]])) };
}

/** מזהה חדש לאפשרות / שורה / ערך בסולם: לא חוזר על מזהה שכבר היה באותה שאלה, גם אם נמחק */
export function newSubId(prefix, taken) {
  const set = new Set(taken);
  let n = set.size + 1;
  while (set.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

/**
 * בעיות בטיוטה שמונעות שמירה, כל אחת עם הפריט שבו היא נמצאת: [{ id, message }]. אותן בדיקות עושה השרת (cleanDefinition), כאן הן מוצגות ליד השאלה.
 */
export function definitionProblems(def) {
  const out = [];
  const seen = new Map();
  const roles = new Map();
  (def?.items ?? []).forEach((item, index) => {
    const add = message => out.push({ id: item.id, message });
    const type = typeOf(item);
    if (!type) { add('סוג שאלה לא מוכר'); return; }
    if (!String(item.label ?? '').trim() && item.type !== 'info') add(item.type === 'section' ? 'חסרה כותרת לעמוד' : 'חסר נוסח לשאלה');
    if (item.type === 'info' && !String(item.label ?? '').trim() && !String(item.help ?? '').trim()) add('טקסט ההסבר ריק');
    const list = (rows, what) => {
      if (!rows?.length) return add(`צריך לפחות ${what} אחת`);
      if (rows.some(o => !String(o.label ?? '').trim())) add(`יש ${what} בלי נוסח`);
    };
    if (type.options) list(item.options, 'אפשרות');
    if (item.type === 'grid') {
      list(item.rows, 'שורה');
      if (!item.scale?.length) add('צריך לפחות ערך אחד בסולם'); else if (item.scale.some(o => !String(o.label ?? '').trim())) add('יש ערך בסולם בלי נוסח');
    }
    if (item.role && !item.off) {
      const role = ROLES.find(r => r.key === item.role);
      if (!role || !role.types.includes(item.type)) add(`התפקיד "${roleLabel(item.role)}" לא מתאים לסוג השאלה`);
      else if (roles.has(item.role)) add(`התפקיד "${roleLabel(item.role)}" כבר מוגדר לשאלה "${itemTitle(roles.get(item.role))}"`);
      else roles.set(item.role, item);
    }
    if (item.showIf?.item) {
      const srcIndex = def.items.findIndex(i => i.id === item.showIf.item);
      if (srcIndex < 0) add('התנאי להצגה מפנה לשאלה שנמחקה');
      else if (srcIndex >= index) add(`התנאי להצגה מפנה לשאלה שנמצאת אחרי השאלה הזו ("${itemTitle(def.items[srcIndex])}")`);
      else if (item.showIf.op !== 'filled' && !(Array.isArray(item.showIf.value) ? item.showIf.value : [item.showIf.value]).filter(Boolean).length) add('בתנאי להצגה לא נבחרה תשובה');
    }
    if (seen.has(item.id)) add('מזהה כפול'); else seen.set(item.id, item);
  });
  return out;
}

/** שאלות שתלויות בשאלה הזו (מוצגות רק לפי התשובה עליה) */
export const dependentsOf = (def, id) => (def?.items ?? []).filter(i => i.showIf?.item === id);

/** תיאור התנאי של שאלה מותנית, במשפט */
export function conditionText(def, item) {
  const c = item?.showIf;
  if (!c?.item) return '';
  const src = itemById(def, c.item);
  if (!src) return 'מוצגת לפי שאלה שנמחקה';
  if (c.op === 'filled') return `מוצגת רק אם יש תשובה על "${itemTitle(src)}"`;
  const values = (Array.isArray(c.value) ? c.value : [c.value]).map(v => (v === 'other' ? 'אחר' : src.type === 'consent' ? (v === 'yes' ? 'סומן' : 'לא סומן') : (src.options ?? []).find(o => o.id === v)?.label ?? v));
  return `מוצגת רק אם התשובה על "${itemTitle(src)}" ${c.op === 'not' ? 'אינה' : 'היא'} ${values.map(v => `"${v}"`).join(' או ')}`;
}
