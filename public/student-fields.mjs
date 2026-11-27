// השדות שאפשר להציג במסד התלמידים, בכל אחת מהתצוגות (טבלה, רשימה, אריחים, אריחים גדולים).
// לכל תצוגה בחירה משלה: אילו שדות ובאיזה סדר. נשמר לכל משתמש ולכל תצוגה, והאדמין יכול לקבוע ברירת מחדל לכולם.
//
// הוספת שדה = שורה אחת ברשימה STUDENT_FIELDS:
//   { key: 'chavrutas', label: 'חברותות', get: s => s.chavrutas?.join(', ') ?? '' },
// - get(s, h): הטקסט של השדה (לייצוא, למיון ולאריחים). s = התלמיד כפי שמגיע מ־/api/students.
// - cell(s, h) (רשות): תצוגה עשירה בטבלה, ברשימה ובאריח (קישור, תגית). h = עזרים מהמסך (el, phoneLink, pctBlock, ...).
// - kind (רשות): איך השדה מוצג באריח ובשורת הרשימה. 'meta' = בשורת המשנה בלי כותרת (קבוצה, ישיבה),
//   'badge' = תגית בתחתית (נוכחות, סטטוס), בלי ערך = שורה "כותרת: ערך". ברירת מחדל: שורה.
// - bare (רשות): באריח וברשימה בלי הכותרת, כי הערך מובן לבד (פלאפון, מייל).
// - sort (רשות): ערך למיון בטבלה כשהטקסט לא ממוין נכון (תאריך ISO, מספר).
// - group (רשות): הכותרת שתחתיה השדה מופיע בחלונית הבחירה. ברירת מחדל: "פרטים".
// השדה מופיע מיד בחלונית הבחירה בכל התצוגות. אם הנתון עוד לא נשלח מהשרת, מוסיפים אותו ב־GET /api/students (src/staff.mjs).
//
// הקובץ לא תלוי ב־DOM (אפשר לבדוק אותו ב־node): כל מה שמצייר מגיע דרך h.

import { hebrewDate, gregorianLong } from './hebrew.mjs';
import { formatPhone } from './phones.mjs';

const phone = v => (v ? formatPhone(v) : '');
const phoneCell = key => (s, h) => (s[key] ? h.phoneLink(s[key]) : '');
const mailCell = key => (s, h) => (s[key] ? h.emailLink(s[key], { studentId: s.id }) : '');

export const STUDENT_FIELDS = [
  { key: 'group', label: 'קבוצה', kind: 'meta', get: s => s.group ?? '' },
  { key: 'yeshiva', label: 'ישיבה', kind: 'meta', get: s => s.yeshiva ?? '' },
  { key: 'status', label: 'סטטוס', kind: 'badge', get: s => s.statusLabel ?? '', cell: (s, h) => h.statusTag(s, { always: true }), card: (s, h) => h.statusTag(s) },
  { key: 'studentNo', label: 'מספר מזהה', get: s => String(s.studentNo ?? '') },
  { key: 'chavrutas', label: 'חברותות', get: s => s.chavrutas ?? '' },
  { key: 'study', label: 'חומר לימוד', get: s => s.study ?? '' },                          // round 11: filled by the students screen from /api/chavrutas
  // "בוואטסאפ": הודעת וואטסאפ למספר של התלמיד נמסרה, עם מועד הבדיקה (src/wa-presence.mjs)
  { key: 'whatsapp', label: 'בוואטסאפ', kind: 'badge', get: (s, h) => (h?.waText ? h.waText(s.whatsapp) : s.whatsapp?.on ? 'בוואטסאפ' : ''),
    cell: (s, h) => h.waBadge(s.whatsapp, { off: true }) ?? '', card: (s, h) => h.waBadge(s.whatsapp) ?? '' },             // round 10: filled by the students screen from /api/chavrutas
  { key: 'att', label: 'נוכחות', group: 'נוכחות', kind: 'badge', get: s => s.att?.overall?.primary ?? '', cell: (s, h) => h.pctBlock(s.att?.overall) },
  { key: 'absentToday', label: 'לא נכח היום', group: 'נוכחות', kind: 'badge', get: s => (s.att?.absentToday ? 'לא נכח היום' : ''),
    cell: (s, h) => (s.att?.absentToday ? h.el('span', { class: 'pill pill-absent' }, 'לא נכח היום') : '') },
  { key: 'streak', label: 'רצף חיסורים', group: 'נוכחות', get: s => (s.att?.streak ? String(s.att.streak) : ''),
    cell: (s, h) => ((s.att?.streak ?? 0) >= 3 ? h.el('span', { class: 'pill pill-absent' }, String(s.att.streak)) : String(s.att?.streak || '')) },
  { key: 'phone', label: 'פלאפון', bare: true, get: s => phone(s.phone), cell: phoneCell('phone') },
  { key: 'phoneAlt', label: 'פלאפון נוסף', get: s => phone(s.phoneAlt), cell: phoneCell('phoneAlt') },
  { key: 'email', label: 'מייל', bare: true, get: s => s.email ?? '', cell: mailCell('email') },
  { key: 'dorm', label: 'פנימייה', kind: 'meta', get: s => s.dormName ?? '' },
  { key: 'room', label: 'חדר', get: s => s.dormRoom ?? '' },
  { key: 'kvutzaYear', label: 'שנת קבוצה', kind: 'meta', get: s => s.kvutzaYear ?? '' },
  { key: 'fullName', label: 'שם מלא', get: s => s.fullName ?? s.name ?? '' },
  { key: 'enrolledOn', label: 'תאריך כניסה', get: s => (s.enrolledOn ? hebrewDate(s.enrolledOn) : ''), sort: s => s.enrolledOn ?? '' },
  { key: 'birthHebrew', label: 'לידה (עברי)', get: (s, h) => h.birthText?.(s.birthHebrewManual) ?? '' },
  { key: 'birthDate', label: 'לידה (לועזי)', get: s => (s.birthDate ? gregorianLong(s.birthDate) : ''), sort: s => s.birthDate ?? '' },
  { key: 'father', label: 'שם האב', group: 'משפחה', get: s => s.father ?? '' },
  { key: 'fatherPhone', label: 'טלפון האב', group: 'משפחה', get: s => phone(s.fatherPhone), cell: phoneCell('fatherPhone') },
  { key: 'fatherEmail', label: 'מייל האב', group: 'משפחה', get: s => s.fatherEmail ?? '', cell: mailCell('fatherEmail') },
  { key: 'mother', label: 'שם האם', group: 'משפחה', get: s => s.mother ?? '' },
  { key: 'motherPhone', label: 'טלפון האם', group: 'משפחה', get: s => phone(s.motherPhone), cell: phoneCell('motherPhone') },
  { key: 'motherEmail', label: 'מייל האם', group: 'משפחה', get: s => s.motherEmail ?? '', cell: mailCell('motherEmail') },
  { key: 'city', label: 'עיר', group: 'משפחה', kind: 'meta', get: s => s.city ?? '' },
  // ציונים: נטענים רק כשאחד משדות הציונים מוצג (h.grades, מ־GET /api/grades/summary)
  { key: 'gradeLatest', label: 'ציון אחרון', group: 'ציונים', needs: 'grades', get: (s, h) => gradeText(h.grades?.latest(s.id)), sort: (s, h) => h.grades?.latest(s.id)?.pct ?? '',
    cell: (s, h) => gradeCell(h, h.grades?.latest(s.id), { withTitle: true }) },
  { key: 'gradeAvg', label: 'ממוצע ציונים', group: 'ציונים', needs: 'grades', get: (s, h) => { const a = h.grades?.average(s.id); return a == null ? '' : `${a}%`; }, sort: (s, h) => h.grades?.average(s.id) ?? '',
    cell: (s, h) => { const a = h.grades?.average(s.id); return a == null ? '' : h.el('span', { class: 'grade-val', title: 'ממוצע באחוזים מכל המבחנים שנבדקו' }, `${a}%`); } },
];

/** שדה של מבחן אחד: exam:<מזהה המבחן> */
export const EXAM_PREFIX = 'exam:';
export function examField(exam) {
  return {
    key: `${EXAM_PREFIX}${exam.id}`, label: `ציון: ${exam.title}`, group: 'ציונים', needs: 'grades', exam,
    get: (s, h) => gradeText(h.grades?.of(s.id, exam.id)), sort: (s, h) => h.grades?.of(s.id, exam.id)?.grade ?? '',
    cell: (s, h) => gradeCell(h, h.grades?.of(s.id, exam.id)),
  };
}
// "45/50" is kept left to right inside Hebrew text (otherwise it shows as 50/45)
const gradeText = g => (g ? (g.max && g.max !== 100 ? `\u2066${g.grade}/${g.max}\u2069` : String(g.grade)) : '');
function gradeCell(h, g, { withTitle = false } = {}) {
  if (!g) return '';
  return h.el('span', { class: 'grade-val', 'data-sort': String(g.pct ?? g.grade), title: [g.title, g.date ? hebrewDate(g.date, { style: 'short' }) : null].filter(Boolean).join(' · ') },
    h.el('bdi', { dir: 'ltr' }, h.el('strong', {}, String(g.grade)), g.max && g.max !== 100 ? h.el('span', { class: 'muted' }, `/${g.max}`) : null),
    withTitle && g.title ? h.el('span', { class: 'muted grade-of' }, ` · ${g.title}`) : null);
}

/** התצוגות של מסד התלמידים, וברירת המחדל של השדות בכל אחת (כמו שהן נראו לפני שאפשר היה לבחור) */
export const VIEW_DEFAULTS = {
  details: ['group', 'yeshiva', 'status', 'att', 'streak', 'phone', 'dorm', 'room'],
  list: ['group', 'yeshiva', 'status', 'att', 'phone'],
  tiles: ['group', 'yeshiva', 'att', 'absentToday', 'status'],
  large: ['group', 'yeshiva', 'att', 'absentToday', 'status'],
};
/** מפתח ההעדפה של כל תצוגה. הטבלה ממשיכה להשתמש ב־studentsCols, כדי שבחירות קודמות של עמודות יישמרו. */
export const prefKeyFor = view => (view === 'details' ? 'studentsCols' : `studentsFields.${view}`);

const BY_KEY = new Map(STUDENT_FIELDS.map(f => [f.key, f]));
/** הגדרת שדה לפי המפתח (כולל שדה של מבחן, אם המבחן ברשימה) */
export function fieldDef(key, exams = []) {
  if (BY_KEY.has(key)) return BY_KEY.get(key);
  if (String(key).startsWith(EXAM_PREFIX)) {
    const exam = exams.find(e => `${EXAM_PREFIX}${e.id}` === key);
    return exam ? examField(exam) : null;
  }
  return null;
}

/** רשימת שדות נקייה: רק מפתחות מוכרים (או של מבחן), בלי כפילויות, באותו סדר */
export function cleanFields(list, fallback) {
  if (!Array.isArray(list)) return [...fallback];
  const out = [];
  for (const k of list) if (typeof k === 'string' && (BY_KEY.has(k) || /^exam:[\w-]{1,60}$/.test(k)) && !out.includes(k)) out.push(k);
  return out;
}

/** השדות של תצוגה לפי ההעדפות (loadPref של המסך) */
export function fieldsFor(view, loadPref) {
  const fallback = VIEW_DEFAULTS[view] ?? VIEW_DEFAULTS.details;
  return cleanFields(loadPref(prefKeyFor(view), fallback), fallback);
}

/** האם צריך את נתוני הציונים בשביל השדות האלה */
export const needsGrades = keys => keys.some(k => k.startsWith(EXAM_PREFIX) || BY_KEY.get(k)?.needs === 'grades');

/**
 * הציונים לתצוגה, מתוך התשובה של GET /api/grades/summary:
 * { exams: [{ id, title, date, maxGrade }], grades: [{ studentId, examId, grade }] }
 * latest = המבחן האחרון שנבדק לתלמיד; average = ממוצע באחוזים (כל מבחן לפי הציון המרבי שלו), מעוגל.
 */
export function gradeIndex(summary) {
  const exams = new Map((summary?.exams ?? []).map(e => [e.id, e]));
  const by = new Map();
  for (const g of summary?.grades ?? []) {
    const e = exams.get(g.examId);
    if (!e || g.grade == null) continue;
    const max = Number(e.maxGrade ?? 100) || 100;
    if (!by.has(g.studentId)) by.set(g.studentId, []);
    by.get(g.studentId).push({ examId: e.id, title: e.title, date: e.date, grade: Number(g.grade), max, pct: Math.round((Number(g.grade) / max) * 1000) / 10 });
  }
  for (const list of by.values()) list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return {
    exams: [...exams.values()],
    of: (sid, examId) => by.get(sid)?.find(x => x.examId === examId) ?? null,
    latest: sid => by.get(sid)?.[0] ?? null,
    average: sid => { const l = by.get(sid); return l?.length ? Math.round(l.reduce((a, x) => a + x.pct, 0) / l.length) : null; },
    list: sid => by.get(sid) ?? [],
  };
}
