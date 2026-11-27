// לוח הבקרה האישי: מבנה משותף לשרת ולדפדפן.
// כל משתמש בוחר אילו משבצות ורשימות מופיעות, באיזה סדר ועם אילו פרמטרים. בלי בחירה: ברירת המחדל שהאדמין קבע,
// ובלי זו: ברירת המחדל של המערכת (SYSTEM_LAYOUT), שהיא בדיוק לוח הבקרה כפי שהיה עד עכשיו.
import { normalizeFilter, resolvePeriod } from './filter-core.mjs';

export const LAYOUT_PREF = 'dashLayout';

/** single: רק אחת מסוגה בלוח · size: third / half / full (שליש, חצי או כל הרוחב) */
export const WIDGETS = {
  hero: { label: 'פתיחה: שלום, תאריך וכפתורים מהירים', size: 'full', single: true },
  kpi: { label: 'משבצת אחוז נוכחות', size: 'third' },
  absent: { label: 'לא נכחו באף סדר ביום האחרון', size: 'full', single: true },
  current: { label: 'הסדר הנוכחי והתקדמות הרישום', size: 'half', single: true },
  attention: { label: 'דורש טיפול', size: 'half', single: true },
  list: { label: 'רשימת תלמידים לפי סינון', size: 'full' },
  mine: { label: 'התזכורות והמשימות שלי', size: 'half', single: true },
  approvals: { label: 'באישור היום', size: 'half', single: true },
  tracking: { label: 'רשימות המעקב שלי', size: 'half', single: true },
};
export const SIZES = [['third', 'שליש'], ['half', 'חצי'], ['full', 'כל הרוחב']];

export const KPI_PERIODS = [['today', 'היום'], ['yesterday', 'אתמול'], ['week', 'השבוע'], ['lastweek', 'שבוע שעבר'], ['days', 'ימים אחרונים'],
  ['month', 'החודש'], ['lastmonth', 'חודש קודם'], ['year', 'מתחילת השנה']];

/** פריטי "דורש טיפול" המובנים. streaks כבוי כברירת מחדל (כמו שהיה). */
export const ATTENTION_ITEMS = [['faults', 'תקלות מהיומיים האחרונים'], ['approvals', 'כמה תלמידים באישור היום'], ['returned', 'מושהים שנרשמו בשבוע האחרון'],
  ['notHeld', 'סדרים שהסתיימו היום בלי רישום'], ['streaks', 'רצף חיסורים']];
export const ATTENTION_DEFAULT = Object.freeze({ faults: true, approvals: true, returned: true, notHeld: true, streaks: false });

export const SYSTEM_LAYOUT = Object.freeze({ v: 1, widgets: [
  { id: 'hero', type: 'hero' },
  { id: 'kpi-today', type: 'kpi', period: 'today' },
  { id: 'kpi-week', type: 'kpi', period: 'week' },
  { id: 'kpi-30', type: 'kpi', period: 'days', days: 30 },
  { id: 'absent', type: 'absent' },
  { id: 'current', type: 'current' },
  { id: 'attention', type: 'attention' },
] });

const MAX_WIDGETS = 24;
const MAX_RULES = 12;
const text = (v, max = 80) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const ids = v => [...new Set((Array.isArray(v) ? v : []).map(x => String(x).slice(0, 60)).filter(Boolean))].slice(0, 40);
const intIn = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt; };
const PERIOD_KEYS = new Set(KPI_PERIODS.map(p => p[0]));
const SIZE_KEYS = new Set(SIZES.map(s => s[0]));

/** כלל אחד של "דורש טיפול" או רשימה: כותרת וסינון מתקדם */
function cleanRule(r, i) {
  const filter = normalizeFilter(r?.filter);
  if (!filter) return null;
  return { id: text(r.id, 30) || `r${i + 1}`, title: text(r.title, 80) || 'כלל בלי שם', filter };
}

/** ניקוי של מבנה לוח שהגיע מהמשתמש: סוגים מוכרים בלבד, פרמטרים בטווח, מזהים ייחודיים */
export function normalizeLayout(raw) {
  const list = Array.isArray(raw?.widgets) ? raw.widgets : null;
  if (!list) return null;
  const out = [];
  const seenIds = new Set();
  const seenSingle = new Set();
  for (const w of list.slice(0, MAX_WIDGETS)) {
    const type = String(w?.type ?? '');
    const def = WIDGETS[type];
    if (!def) continue;
    if (def.single) { if (seenSingle.has(type)) continue; seenSingle.add(type); }
    let id = text(w.id, 40) || type;
    while (seenIds.has(id)) id = `${id}-${out.length}`;
    seenIds.add(id);
    const c = { id, type };
    if (w.size && SIZE_KEYS.has(w.size) && w.size !== def.size) c.size = w.size;
    if (text(w.title)) c.title = text(w.title);
    if (['kpi', 'absent', 'current', 'approvals'].includes(type) && ids(w.groups).length) c.groups = ids(w.groups);
    if (type === 'kpi') {
      c.period = PERIOD_KEYS.has(w.period) ? w.period : 'today';
      if (c.period === 'days') c.days = intIn(w.days, 1, 400, 30);
      if (ids(w.sederIds).length) c.sederIds = ids(w.sederIds);
    }
    if (type === 'attention') {
      const show = {};
      for (const [k] of ATTENTION_ITEMS) if (w.show && typeof w.show[k] === 'boolean' && w.show[k] !== ATTENTION_DEFAULT[k]) show[k] = w.show[k];
      if (Object.keys(show).length) c.show = show;
      if (w.streakMin != null && intIn(w.streakMin, 2, 60, 3) !== 3) c.streakMin = intIn(w.streakMin, 2, 60, 3);
      const rules = (Array.isArray(w.rules) ? w.rules : []).slice(0, MAX_RULES).map(cleanRule).filter(Boolean);
      if (rules.length) c.rules = rules;
    }
    if (type === 'list') {
      const filter = normalizeFilter(w.filter);
      if (!filter) continue;
      c.filter = filter;
      c.limit = intIn(w.limit, 3, 200, 24);
    }
    if (type === 'mine') c.days = intIn(w.days, 0, 30, 1);
    out.push(c);
  }
  return { v: 1, widgets: out };
}

export const sizeOf = w => w.size ?? WIDGETS[w.type]?.size ?? 'full';
export const showOf = w => ({ ...ATTENTION_DEFAULT, ...(w.show ?? {}) });

/** הטווח של משבצת נוכחות (מתאריך, עד תאריך) */
export function kpiRange(w, today, yearStart) {
  const period = w.period === 'days' ? { kind: 'days', days: w.days ?? 30 } : { kind: w.period ?? 'today' };
  return resolvePeriod(period, today, yearStart)[0];
}

/** הכותרת וההערה של משבצת נוכחות. ברירות המחדל זהות למה שהיה. */
export function kpiLabel(w) {
  if (w.title) return { label: w.title, note: null };
  if (w.period === 'today') return { label: 'נוכחות היום', note: null };
  if (w.period === 'week') return { label: 'השבוע', note: 'מיום ראשון' };
  if (w.period === 'days') return { label: `${w.days ?? 30} הימים האחרונים`, note: null };
  return { label: KPI_PERIODS.find(p => p[0] === w.period)?.[1] ?? 'נוכחות', note: null };
}

/** תיאור קצר של משבצת לרשימה בחלונית ההתאמה */
export function widgetLabel(w) {
  if (w.type === 'kpi') return `אחוז נוכחות: ${kpiLabel(w).label}`;
  if (w.type === 'list') return `${WIDGETS.list.label}: ${w.title ?? ''}`.trim();
  return w.title ? `${WIDGETS[w.type]?.label}: ${w.title}` : WIDGETS[w.type]?.label ?? w.type;
}
