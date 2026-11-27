// סינון מתקדם: מבנה משותף לשרת ולדפדפן.
// עץ של קבוצות כללים: { op: 'and' | 'or', rules: [כלל | קבוצה] }. כלל: { field, cmp, value, value2, values, period, sederIds }.
// דוגמה (מהבקשה של המשתמש): (נוכחות בין 30% ל־45% וגם חסידות עד 20% וגם חסידות ערב עד 90% וגם בין א׳ לז׳ חשוון לא נכח כלל
// וגם דירוג מכשיר 50 ומעלה) או (דירוג מכשיר 80 ומעלה).
// התקופות "דינמיות": "שבוע שעבר" ו"החודש" מחושבים מחדש בכל הפעלה, כך שסינון שמור ממשיך להיות נכון.
import { addDays, weekRange, monthRange, hebrewDate } from './hebrew.mjs';

export const YEAR_START_DEFAULT = '2026-10-12';
const MAX_RULES = 60;
const MAX_DEPTH = 3;

export const CMP_LABEL = { between: 'בין', lte: 'עד', lt: 'פחות מ־', gte: 'לפחות', gt: 'יותר מ־', eq: 'בדיוק', neq: 'לא', notBetween: 'לא בין' };
export const NUM_CMPS = ['between', 'lte', 'lt', 'gte', 'gt', 'eq', 'neq', 'notBetween'];

export const PERIODS = [
  ['year', 'מתחילת השנה'], ['week', 'השבוע'], ['lastweek', 'שבוע שעבר'], ['month', 'החודש'], ['lastmonth', 'חודש קודם'],
  ['today', 'היום'], ['yesterday', 'אתמול'], ['days', 'ימים אחרונים'], ['ranges', 'טווחי תאריכים'],
];

export const SMART_STAGES = [
  ['suspect', 'חשד למכשיר לא מוצהר'], ['ask', 'צריך לבקש אישור הורים'], ['approval', 'מחכה לאישור הורים'], ['refused', 'ההורים סירבו'],
  ['filter', 'מחכה להתקנת חסימה'], ['done', 'מאושר וחסום'], ['ok', 'בלי מכשיר חכם'], ['unknown', 'לא ידוע'],
];
export const STATUSES = [['active', 'פעיל'], ['trial', 'ניסיון'], ['suspended', 'מושהה'], ['left', 'עזב']];

/** השדות שאפשר לסנן לפיהם. kind: list / percent / number / bool / text. period: יש תקופה. sedarim: אפשר לבחור סדרים. */
export const FIELDS = [
  { key: 'group', label: 'קבוצת רישום', kind: 'list', source: 'groups' },
  { key: 'yeshiva', label: 'ישיבה', kind: 'list', source: 'yeshivot' },
  { key: 'status', label: 'סטטוס', kind: 'list', source: 'statuses' },
  { key: 'attendance', label: 'אחוז נוכחות', kind: 'percent', period: true, sedarim: true },
  { key: 'attended', label: 'מספר הסדרים שנכח', kind: 'number', period: true, sedarim: true },
  { key: 'absences', label: 'מספר החיסורים', kind: 'number', period: true, sedarim: true },
  { key: 'lates', label: 'מספר האיחורים', kind: 'number', period: true, sedarim: true },
  { key: 'approved', label: 'סדרים באישור', kind: 'number', period: true, sedarim: true },
  { key: 'absentStreak', label: 'חיסורים רצופים עד היום', kind: 'number' },
  { key: 'absentToday', label: 'לא נכח היום באף סדר', kind: 'bool' },
  { key: 'smartWeighted', label: 'דירוג מכשיר חכם (משוקלל)', kind: 'number', max: 100 },
  { key: 'smartTechnical', label: 'דירוג מכשיר חכם (טכני)', kind: 'number', max: 100 },
  { key: 'smartDeclared', label: 'דירוג מכשיר חכם (הצהרה)', kind: 'number', max: 100 },
  { key: 'smartStage', label: 'מכשיר חכם: שלב הטיפול', kind: 'list', source: 'smartStages' },
  { key: 'hasPhone', label: 'יש לתלמיד טלפון', kind: 'bool' },
  { key: 'hasParentsPhone', label: 'יש להורים טלפון', kind: 'bool' },
  { key: 'hasEmail', label: 'יש לתלמיד מייל', kind: 'bool' },
  // task 6.10: a parent's e-mail or phone that is the student's own (public/contact-checks.mjs; staff only, as every filter)
  { key: 'parentSameContact', label: 'פרטי הורה זהים לשל התלמיד', kind: 'bool' },
  { key: 'onWhatsapp', label: 'התלמיד בוואטסאפ (הודעה נמסרה)', kind: 'bool' },
  { key: 'name', label: 'השם מכיל', kind: 'text' },
  // סבב 11: חומר לימוד. ערך = "<מזהה סדר>|<מפתח החומר>", או "*|<מפתח>" לכל סדר (src/study.mjs, studyLookups)
  { key: 'study', label: 'חומר לימוד', kind: 'list', source: 'materials' },
];
export const FIELD = Object.fromEntries(FIELDS.map(f => [f.key, f]));

const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const num = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/** תקופה → רשימת טווחים [מתאריך, עד תאריך]. today ו־yearStart בפורמט YYYY-MM-DD. */
export function resolvePeriod(period, today, yearStart = YEAR_START_DEFAULT) {
  const p = period && typeof period === 'object' ? period : { kind: 'year' };
  const [ws, we] = weekRange(today);
  const [ms] = monthRange(today);
  switch (p.kind) {
    case 'week': return [[ws, today]];
    case 'lastweek': return [[addDays(ws, -7), addDays(we, -7)]];
    case 'month': return [[ms, today]];
    case 'lastmonth': return [monthRange(addDays(ms, -1))];
    case 'today': return [[today, today]];
    case 'yesterday': return [[addDays(today, -1), addDays(today, -1)]];
    case 'days': { const n = Math.min(400, Math.max(1, Math.round(num(p.days) ?? 7))); return [[addDays(today, -(n - 1)), today]]; }
    case 'ranges': {
      const list = (Array.isArray(p.ranges) ? p.ranges : []).filter(r => r && isDate(r.from) && isDate(r.to)).slice(0, 12)
        .map(r => (r.from <= r.to ? [r.from, r.to] : [r.to, r.from]))
        .map(([a, b]) => [a < yearStart ? yearStart : a, b > today ? today : b]).filter(([a, b]) => a <= b);
      return list.length ? list : [[yearStart, today]];
    }
    default: return [[yearStart, today]];
  }
}

export function periodLabel(period) {
  const p = period && typeof period === 'object' ? period : { kind: 'year' };
  if (p.kind === 'days') return `${num(p.days) ?? 7} ימים אחרונים`;
  if (p.kind === 'ranges') {
    const list = (p.ranges ?? []).filter(r => isDate(r?.from) && isDate(r?.to));
    return list.length ? list.map(r => `${hebrewDate(r.from)} – ${hebrewDate(r.to)}`).join(', ') : 'טווח תאריכים';
  }
  return (PERIODS.find(x => x[0] === p.kind) ?? PERIODS[0])[1];
}

function normalizePeriod(period) {
  const p = period && typeof period === 'object' ? period : { kind: 'year' };
  const out = { kind: PERIODS.some(x => x[0] === p.kind) ? p.kind : 'year' };
  if (out.kind === 'days') out.days = Math.min(400, Math.max(1, Math.round(num(p.days) ?? 7)));
  if (out.kind === 'ranges') out.ranges = (Array.isArray(p.ranges) ? p.ranges : []).filter(x => isDate(x?.from) && isDate(x?.to)).slice(0, 12).map(x => ({ from: x.from, to: x.to }));
  return out;
}
export { normalizePeriod };

function normalizeRule(r) {
  const f = FIELD[r?.field];
  if (!f) return null;
  const out = { field: f.key };
  if (f.kind === 'list') {
    out.values = [...new Set((Array.isArray(r.values) ? r.values : []).map(String))].slice(0, 200);
    out.cmp = r.cmp === 'notIn' ? 'notIn' : 'in';
    if (!out.values.length) return null;
  } else if (f.kind === 'percent' || f.kind === 'number') {
    out.cmp = NUM_CMPS.includes(r.cmp) ? r.cmp : 'lte';
    out.value = num(r.value);
    if (out.value == null) return null;
    if (out.cmp === 'between' || out.cmp === 'notBetween') {
      out.value2 = num(r.value2);
      if (out.value2 == null) return null;
      if (out.value2 < out.value) [out.value, out.value2] = [out.value2, out.value];
    }
  } else if (f.kind === 'bool') {
    out.value = r.value !== false && r.value !== 'false' && r.value !== 0;
  } else if (f.kind === 'text') {
    out.value = String(r.value ?? '').trim().slice(0, 80);
    if (!out.value) return null;
  }
  if (f.period) out.period = normalizePeriod(r.period);
  if (f.sedarim && Array.isArray(r.sederIds) && r.sederIds.length) out.sederIds = [...new Set(r.sederIds.map(String))].slice(0, 50);
  return out;
}

/** מנקה ובודק עץ סינון. מחזיר null כשאין בו אף כלל תקין. */
export function normalizeFilter(filter) {
  let count = 0;
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node.rules)) {
      if (depth > MAX_DEPTH) return null;
      const rules = node.rules.map(r => walk(r, depth + 1)).filter(Boolean);
      return rules.length ? { op: node.op === 'or' ? 'or' : 'and', rules } : null;
    }
    if (++count > MAX_RULES) return null;
    return normalizeRule(node);
  };
  const out = walk(filter, 0);
  if (!out) return null;
  return out.rules ? out : { op: 'and', rules: [out] };
}

/** כל הכללים בעץ (לא הקבוצות) */
export function flatRules(filter) {
  const out = [];
  const walk = n => { if (!n) return; if (Array.isArray(n.rules)) n.rules.forEach(walk); else out.push(n); };
  walk(filter);
  return out;
}

export function compareNum(cmp, x, a, b) {
  if (x == null || Number.isNaN(x)) return false;
  switch (cmp) {
    case 'lt': return x < a;
    case 'lte': return x <= a;
    case 'gt': return x > a;
    case 'gte': return x >= a;
    case 'eq': return x === a;
    case 'neq': return x !== a;
    case 'between': return x >= a && x <= b;
    case 'notBetween': return x < a || x > b;
    default: return false;
  }
}

/** תיאור בעברית, למשל לסיכום מעל טבלה או בהודעה שנשמרה */
export function describeFilter(filter, lookups = {}) {
  const f = normalizeFilter(filter);
  if (!f) return '';
  const nameOf = (source, id) => {
    const list = source === 'statuses' ? STATUSES : source === 'smartStages' ? SMART_STAGES : (lookups[source] ?? []).map(x => [x.id, x.name]);
    return list.find(x => String(x[0]) === String(id))?.[1] ?? id;
  };
  const sederName = id => (lookups.buckets ?? []).find(b => b.id === id)?.name ?? id;
  const rule = r => {
    const def = FIELD[r.field];
    if (def.kind === 'list') return `${def.label}${r.cmp === 'notIn' ? ' שאינה' : ':'} ${r.values.map(v => nameOf(def.source, v)).join(' / ')}`;
    if (def.kind === 'bool') return r.value ? def.label : `לא: ${def.label}`;
    if (def.kind === 'text') return `${def.label} "${r.value}"`;
    const unit = def.kind === 'percent' ? '%' : '';
    const val = r.cmp === 'between' || r.cmp === 'notBetween' ? `${CMP_LABEL[r.cmp]} ${r.value}${unit} ל־${r.value2}${unit}` : `${CMP_LABEL[r.cmp]} ${r.value}${unit}`;
    const sed = r.sederIds?.length ? ` ב${r.sederIds.map(sederName).join(', ')}` : '';
    return `${def.label}${sed} ${val}${def.period ? ` (${periodLabel(r.period)})` : ''}`;
  };
  const group = (g, top) => {
    const parts = g.rules.map(x => (x.rules ? group(x, false) : rule(x)));
    const text = parts.join(g.op === 'or' ? ' או ' : ' וגם ');
    return top || parts.length < 2 ? text : `(${text})`;
  };
  return group(f, true);
}

export const emptyFilter = () => ({ op: 'and', rules: [] });
