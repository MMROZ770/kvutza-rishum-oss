// קבלת תלמידים: רכיבי תצוגה קטנים שמשותפים לכל מסכי המודול (רשימה, תיק, דירוג, אסיפה, התאמות, תכתובת, משרד).
//   stageChip(stage)            תווית השלב, בצבע לפי קבוצת השלב
//   gradeChip(grade)            אחת מתשע הדרגות (hint: הצעה מחושבת, בקו מקווקו)
//   missingChips(a)             מה חסר בתיק, כתוויות קטנות
//   waitingBadge(a)             "ממתין 3 ימים" בצבע לפי הגיל (null כשלא ממתין)
//   applicantLine(a)            שורה קצרה של מועמד: תמונה, שם, מספר, ישיבה, שלב (קישור לתיק)
//   applicantPhoto(a)           תמונה עגולה, או ראשי תיבות
//   gradePicker({ value, hint, onPick })   תשע הדרגות ככפתורים (3×3 בטלפון)
//   conditionChip(c) / conditionWords(c)   תנאי קבלה בלשון ההנהלה: "תנאים" ← "חתם תנאים", "משכון" ← "נתן משכון"
//   eventText(e, { names })     שורת היסטוריה במשפט עברי. חלק אחר מוסיף סוגים משלו: registerEventTexts({ 'kind': (data, e) => 'משפט' })
import { el, icon } from './ui.mjs';
import { href } from './nav.mjs';
import { STAGES, stageLabel, MISSING, missingLabel, applicantName, decisionLabel, trackLabel, gradeFamily } from './adm-shared.mjs';

// ===== שלב =====
export function stageChip(stage, { manual = false, title } = {}) {
  const s = STAGES.find(x => x.key === stage);
  return el('span', { class: `adm-chip adm-stage adm-stage-${s?.key ?? 'unknown'} adm-group-${s?.group ?? 'open'}`, title: title ?? (manual ? `${s?.hint ?? ''} (נקבע ידנית)`.trim() : s?.hint || null) },
    stageLabel(stage), manual ? el('span', { class: 'adm-chip-mark', 'aria-label': 'נקבע ידנית' }, icon('lock', { size: 12 })) : null);
}

// ===== דרגה =====
/** hint: true = זו הצעה מחושבת, לא דרגה שנקבעה */
export function gradeChip(grade, { hint = false, empty = '' } = {}) {
  if (!grade) return empty ? el('span', { class: 'adm-grade adm-grade-none' }, empty) : null;
  const family = gradeFamily(grade);
  return el('span', { class: `adm-grade adm-grade-${family}${hint ? ' adm-grade-hint' : ''}`, dir: 'rtl', title: hint ? `הצעה מחושבת: ${grade}` : `דרגה ${grade}` }, grade);
}

/**
 * עשר הדרגות ככפתורים. לחיצה על הדרגה שנבחרה מנקה אותה (onPick(null)).
 * @param {{ value?: string|null, hint?: string|null, onPick: (grade: string|null) => void, disabled?: boolean, label?: string }} options
 */
export function gradePicker({ value = null, hint = null, onPick, disabled = false, label = 'דרגה' } = {}) {
  const rows = [['א+', 'א', 'א-'], ['ב+', 'ב', 'ב-'], ['ג+', 'ג', 'ג-'], ['ד']];
  const box = el('div', { class: 'adm-grade-picker', role: 'group', 'aria-label': label });
  const paint = () => { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.grade === box.value)); };
  box.value = value;
  for (const [n, row] of rows.entries()) {
    for (const g of row) {
      box.append(el('button', { type: 'button', class: `adm-grade-btn adm-grade-${'abcd'[n]}${g === hint ? ' adm-grade-suggested' : ''}`, 'data-grade': g, disabled, title: g === hint ? `${g} (ההצעה המחושבת)` : g,
        onclick: () => { box.value = box.value === g ? null : g; paint(); onPick?.(box.value); } }, g));
    }
  }
  paint();
  box.setValue = v => { box.value = v; paint(); };
  return box;
}

// ===== מה חסר =====
/** max: כמה תוויות להציג לפני "+N" (0 = הכל) */
export function missingChips(a, { max = 0 } = {}) {
  const have = new Set(a?.missing ?? []);
  const list = MISSING.filter(m => have.has(m.key));
  if (!list.length) return null;
  const shown = max ? list.slice(0, max) : list;
  return el('span', { class: 'adm-missing', role: 'list', 'aria-label': 'מה חסר' },
    shown.map(m => el('span', { class: `adm-chip adm-miss adm-miss-${m.key}`, role: 'listitem', title: m.hint }, missingLabel(m.key))),
    list.length > shown.length ? el('span', { class: 'adm-chip adm-miss', title: list.slice(shown.length).map(m => m.label).join(', ') }, `+${list.length - shown.length}`) : null);
}

// ===== המתנה לתשובה שלנו =====
/** כמה זמן עבר, במילים: "פחות משעה", "5 שעות", "יום", "3 ימים" */
export function ageText(since, now = new Date()) {
  const ms = Math.max(0, now.getTime() - new Date(since).getTime());
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return 'פחות משעה';
  if (hours < 24) return hours === 1 ? 'שעה' : hours === 2 ? 'שעתיים' : `${hours} שעות`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'יום' : days === 2 ? 'יומיים' : `${days} ימים`;
}
/** הצבע של גיל ההמתנה: fresh (עד יום) · warn (יותר מיום) · late (יותר מ־slaDays) */
export function ageTone(since, { slaDays = 2, now = new Date() } = {}) {
  const days = (now.getTime() - new Date(since).getTime()) / 86_400_000;
  return days >= slaDays ? 'late' : days >= Math.min(1, slaDays / 2) ? 'warn' : 'fresh';
}
export function waitingBadge(a, { slaDays = 2, now = new Date(), short = false } = {}) {
  if (!a?.waitingSince) return null;
  const tone = ageTone(a.waitingSince, { slaDays, now });
  const text = ageText(a.waitingSince, now);
  return el('span', { class: `adm-chip adm-wait adm-wait-${tone}`, title: 'כתב לנו ועוד לא ענינו', 'data-sort': String(new Date(a.waitingSince).getTime()) },
    icon('clock', { size: 13 }), short ? text : `ממתין ${text}`);
}

// ===== תמונה ושורת מועמד =====
const initials = a => [a?.lastName, a?.firstName].map(w => String(w ?? '').trim()[0] ?? '').join('');
export const photoSrc = a => (a?.photoFile ? `/api/admissions/file?id=${encodeURIComponent(a.photoFile)}` : null);
export function applicantPhoto(a, { size = 40, className = '' } = {}) {
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(11, Math.round(size * 0.36))}px` };
  const fallback = () => el('span', { class: `avatar avatar-initials adm-photo ${className}`, style, 'aria-hidden': 'true' }, initials(a));
  const src = photoSrc(a);
  if (!src) return fallback();
  const img = el('img', { class: 'avatar-img', src, alt: '', loading: 'lazy', decoding: 'async', width: size, height: size });
  const wrap = el('span', { class: `avatar adm-photo ${className}`, style }, img);
  img.addEventListener('error', () => wrap.replaceWith(fallback()), { once: true });
  return wrap;
}
export const applicantHref = (a, params = {}) => href(`/admissions/a/${encodeURIComponent(a.id)}`, params);
/** שורה קצרה של מועמד. link: false = בלי קישור לתיק (למשל בתוך חלונית בחירה) */
export function applicantLine(a, { link = true, stage = true, photo = true, extra = null } = {}) {
  const body = [
    photo ? applicantPhoto(a, { size: 34 }) : null,
    el('span', { class: 'adm-line-main' },
      el('span', { class: 'adm-line-name' }, applicantName(a), a.nickname ? el('span', { class: 'adm-line-nick' }, ` (${a.nickname})`) : null),
      el('span', { class: 'adm-line-sub' }, [a.no ? `מס׳ ${a.no}` : null, a.yeshiva].filter(Boolean).join(' · '))),
    stage && a.stage ? stageChip(a.stage, { manual: a.stageManual }) : null,
    a.grade ? gradeChip(a.grade) : null,
    extra,
  ];
  return link ? el('a', { class: 'adm-line', href: applicantHref(a) }, body) : el('span', { class: 'adm-line' }, body);
}

// ===== תנאי קבלה, בלשון ההנהלה =====
const CONDITION_WORDS = {
  terms: { name: 'תנאים', done: 'חתם תנאים', act: 'חתם על התנאים' },
  deposit: { name: 'משכון', done: 'נתן משכון', act: 'נתן את המשכון' },
  other: { name: 'תנאי', done: 'מולא', act: 'התנאי מולא' },
};
/** המילים של תנאי: { name: שם הסוג, state: המצב עכשיו במילים, act: הכיתוב של כפתור הסימון, done: איך נקרא כשמולא } */
export function conditionWords(c) {
  const w = CONDITION_WORDS[c?.kind] ?? CONDITION_WORDS.other;
  const state = c?.status === 'done' ? w.done : c?.status === 'waived' ? 'ויתרנו' : c?.kind === 'other' ? 'פתוח' : w.name;
  return { ...w, state };
}
export function conditionChip(c) {
  const w = conditionWords(c);
  const open = c.status === 'open';
  const label = open ? (c.kind === 'other' ? (c.text || 'תנאי') : w.name) : c.status === 'waived' ? `${w.name}: ויתרנו` : w.done;
  return el('span', { class: `adm-chip adm-cond adm-cond-${c.status}${open && c.blocks !== 'none' ? ' adm-cond-blocks' : ''}`,
    title: [c.text, open ? (c.blocks !== 'none' ? 'מעכב את האישור לשיבוץ' : 'לא מעכב את האישור לשיבוץ') : null].filter(Boolean).join(' · ') },
    c.status === 'done' ? icon('check', { size: 12 }) : open && c.blocks !== 'none' ? icon('lock', { size: 12 }) : null, label);
}

// ===== היסטוריה: כל אירוע במשפט עברי =====
const q = s => (s ? `"${s}"` : '');
const SOURCES = { submission: 'התיק נפתח עם קבלת השאלון', recommendation: 'התיק נפתח מהמלצה שהתקבלה', office: 'התיק נפתח מרשומה של המשרד הגשמי', staff: 'התיק נפתח ידנית', import: 'התיק נפתח בייבוא' };
const onOff = (d, on, off) => (d?.value === false ? off : on);
/** kind → (data, event, { names }) => משפט. חלקים אחרים מוסיפים סוגים משלהם ב־registerEventTexts. */
export const EVENT_TEXTS = {
  'applicant.created': d => SOURCES[d.source] ?? 'התיק נפתח',
  'submission.linked': d => (d.formKind === 'applicant' ? (d.second ? 'התקבל שאלון נוסף (מילוי שני)' : 'התקבל השאלון')
    : d.formKind === 'recommendation' ? `התקבלה המלצה${d.by ? ` מאת ${d.by}` : ''}` : 'טופס שויך לתיק'),
  'submission.received': d => (d.formKind === 'recommendation' ? 'התקבלה המלצה' : d.formKind === 'applicant' ? 'התקבל השאלון' : 'התקבל טופס'),
  'stage.changed': d => `השלב: ${d.label ?? stageLabel(d.to)}`,
  'stage.manual': d => (d.stage ? `השלב נקבע ידנית: ${stageLabel(d.stage)}` : 'השלב חזר לחישוב אוטומטי'),
  'grade.set': d => (d.grade ? `נקבעה דרגה ${d.grade}${d.from ? ` (במקום ${d.from})` : ''}` : 'הדרגה נמחקה') + (d.note ? `. ${d.note}` : ''),
  'decision.set': d => (d.decision ? `החלטה: ${decisionLabel(d.decision)}${d.from ? ` (במקום ${decisionLabel(d.from)})` : ''}` : 'ההחלטה בוטלה') + (d.note ? `. ${d.note}` : ''),
  'condition.added': d => `נוסף תנאי: ${d.text || conditionWords(d).name}${d.blocks === 'none' ? ' (לא מעכב את האישור לשיבוץ)' : ' (מעכב את האישור לשיבוץ)'}`,
  'condition.done': d => `${conditionWords({ ...d, status: 'done' }).done}${d.text && d.kind === 'other' ? `: ${d.text}` : ''}`,
  'condition.changed': d => (d.status === 'waived' ? `ויתרנו על התנאי ${q(d.text)}` : d.status === 'open' ? `התנאי ${q(d.text)} נפתח מחדש` : `התנאי ${q(d.text)} עודכן`),
  'condition.removed': d => `התנאי ${q(d.text)} הוסר`,
  'request.added': d => `ביקשנו השלמה: ${d.text ?? ''}`,
  'request.done': (d, e) => (e.actor === 'staff' ? 'בקשת ההשלמה נסגרה' : 'ההשלמה שביקשנו התקבלה'),
  arrived: d => onOff(d, 'הגיע לישיבה', 'סימון ההגעה בוטל'),
  assembly: d => onOff(d, 'השתתף באסיפת ההיכרות', 'סימון ההשתתפות באסיפה בוטל'),
  'intro.scanned': () => 'טופס ההיכרות נסרק לתיק',
  'office.accepted': d => onOff(d, 'סומן Accepted במשרד הגשמי', 'הסימון במשרד הגשמי בוטל'),
  'union.reported': d => onOff(d, 'דווח לאיגוד תלמידי הקבוצה', 'הדיווח לאיגוד בוטל'),
  'placement.approved': d => (d.auto ? 'מאושר לשיבוץ: התקבל, השתתף באסיפה, ואין תנאי שמעכב' : 'אושר לשיבוץ ידנית'),
  'placement.revoked': d => `האישור לשיבוץ בוטל${d.blockers?.length ? `: ${d.blockers.join(', ')}` : ''}`,
  'hold.set': d => (d.on ? `האישור לשיבוץ נעצר ידנית${d.note ? `: ${d.note}` : ''}` : 'העצירה הידנית הוסרה'),
  'track.set': d => (d.track ? `המסלול: ${trackLabel(d.track)}` : 'המסלול נמחק'),
  assigned: (d, e, { names = {} } = {}) => (d.to ? `האחראי: ${d.toName ?? names[d.to] ?? d.to}` : 'הוסר האחראי'),
  'tags.changed': d => [d.add?.length ? `נוספה תגית: ${d.add.join(', ')}` : null, d.remove?.length ? `הוסרה תגית: ${d.remove.join(', ')}` : null].filter(Boolean).join(' · ') || 'התגיות עודכנו',
  note: d => `הערה: ${d.text ?? ''}`,
  'fields.changed': d => `עודכנו פרטים: ${(d.changes ?? []).map(c => `${c.label ?? c.field}: ${c.from ? `${c.from} ← ` : ''}${c.to || 'נמחק'}`).join(' · ')}`,
  handover: () => 'נפתח כתלמיד במסד התלמידים',
};
/** הוספה (או החלפה) של משפטים לסוגי אירועים. נקרא מכל חלק שרושם אירועים משלו. */
export function registerEventTexts(map) { Object.assign(EVENT_TEXTS, map ?? {}); }
/** האירוע במשפט עברי. סוג שאין לו ניסוח מוצג בשמו, כדי שלא ייעלם מההיסטוריה. */
export function eventText(e, options = {}) {
  const fn = EVENT_TEXTS[e?.kind];
  if (!fn) return `עדכון בתיק (${e?.kind ?? ''})`;
  try { return String(fn(e.data ?? {}, e, options) ?? ''); } catch { return `עדכון בתיק (${e.kind})`; }
}
const ACTORS = { applicant: 'המועמד', recommender: 'הממליץ', system: 'המערכת', office: 'המשרד הגשמי' };
/** מי עשה: שם איש הצוות, או "המועמד" / "הממליץ" / "המערכת" */
export const eventActor = (e, names = {}) => (e.actor === 'staff' ? (names[e.userId] ?? 'הצוות') : ACTORS[e.actor] ?? '');
