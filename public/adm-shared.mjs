// קבלת תלמידים: הקבועים והכללים שמשותפים לשרת ולמסכים (בלי DOM, בלי מסד). השרת מייבא את הקובץ הזה כמו שהוא.

/** תשע הדרגות, מהגבוהה לנמוכה */
// עשר דרגות: א, ב, ג, כל אחת עם פלוס, מינוס או בלי, ו־ד (בלי פלוס ומינוס; נוספה לבקשת המנהל, 20.11.2026)
export const GRADES = ['א+', 'א', 'א-', 'ב+', 'ב', 'ב-', 'ג+', 'ג', 'ג-', 'ד'];
/** משפחת הדרגה (a/b/c/d), לצבע ולסידור הכפתורים */
export const gradeFamily = g => { const i = GRADES.indexOf(g); return i < 0 ? 'none' : i >= 9 ? 'd' : 'abc'[Math.floor(i / 3)]; };
export const gradeRank = g => { const i = GRADES.indexOf(g); return i < 0 ? null : i; };

/** השלבים שמוצגים בלוח, לפי סדר התהליך. group: לצביעה ולסיכומים. */
export const STAGES = [
  { key: 'applied', label: 'נרשם', hint: 'יש שאלון או המלצה, והתיק עוד לא שלם', group: 'open' },
  { key: 'ready', label: 'ממתין לדירוג', hint: 'השאלון וההמלצה התקבלו', group: 'open' },
  { key: 'graded', label: 'דורג, ממתין להחלטה', hint: 'נקבעה דרגה ועוד לא התקבלה החלטה', group: 'open' },
  { key: 'accepted', label: 'התקבל', hint: 'התקבל, ועוד לא הגיע', group: 'in' },
  { key: 'conditional', label: 'התקבל בתנאי', hint: 'התקבל, ויש תנאים שעוד לא מולאו', group: 'in' },
  { key: 'arrived', label: 'הגיע', hint: 'הגיע, ועוד לא השתתף באסיפת ההיכרות', group: 'in' },
  { key: 'assembly', label: 'השתתף באסיפה', hint: 'השתתף באסיפת ההיכרות, ועוד משהו מעכב את האישור לשיבוץ', group: 'in' },
  { key: 'approved', label: 'מאושר לשיבוץ', hint: 'התקבל, השתתף באסיפת ההיכרות, ואין תנאי פתוח שמעכב', group: 'done' },
  { key: 'waitlist', label: 'בהמתנה', hint: 'ההחלטה נדחתה', group: 'out' },
  { key: 'rejected', label: 'לא התקבל', hint: '', group: 'out' },
  { key: 'withdrawn', label: 'ביטל', hint: 'המועמד הודיע שאינו מגיע', group: 'out' },
];
export const STAGE_KEYS = STAGES.map(s => s.key);
export const stageLabel = key => STAGES.find(s => s.key === key)?.label ?? key;

export const DECISIONS = [
  { key: 'accepted', label: 'התקבל' },
  { key: 'conditional', label: 'התקבל בתנאי' },
  { key: 'waitlist', label: 'בהמתנה' },
  { key: 'rejected', label: 'לא התקבל' },
  { key: 'withdrawn', label: 'ביטל' },
];
export const decisionLabel = key => DECISIONS.find(d => d.key === key)?.label ?? '';

/** דרך מי הלינה והתשלום */
export const TRACKS = [
  { key: 'office', label: 'המשרד הגשמי' },
  { key: 'union', label: 'איגוד תלמידי הקבוצה' },
  { key: 'both', label: 'המשרד והאיגוד' },
  { key: 'none', label: 'בלי לינה (סידור עצמי)' },
];
export const trackLabel = key => TRACKS.find(t => t.key === key)?.label ?? 'לא ידוע';

/** סוגי תנאים של "התקבל בתנאי" */
export const CONDITION_KINDS = [
  { key: 'terms', label: 'חתימה על תנאים מיוחדים' },
  { key: 'deposit', label: 'משכון' },
  { key: 'other', label: 'תנאי אחר' },
];

/** מה יכול להיות חסר בתיק של מועמד. הסדר כאן הוא סדר ההצגה. */
export const MISSING = [
  { key: 'questionnaire', label: 'שאלון', hint: 'המועמד עוד לא מילא את טופס הרישום' },
  { key: 'recommendation', label: 'המלצה', hint: 'עוד לא התקבלה המלצה מראש הישיבה' },
  { key: 'contact', label: 'פרטי קשר מאומתים', hint: 'אין טלפון או מייל שאומתו בקוד' },
  { key: 'photo', label: 'תמונה', hint: 'לא הועלתה תמונה' },
  { key: 'answers', label: 'תשובות חובה', hint: 'יש שאלות חובה שלא נענו' },
  { key: 'request', label: 'השלמה שביקשנו', hint: 'ביקשנו מהמועמד השלמה ועוד לא קיבלנו' },
  { key: 'office', label: 'רישום במשרד הגשמי', hint: 'לא נמצא טופס שלו באתר המשרד הגשמי' },
  { key: 'conditions', label: 'תנאים פתוחים', hint: 'יש תנאי קבלה שעוד לא מולא' },
  { key: 'intro', label: 'טופס היכרות', hint: 'השתתף באסיפה, וטופס ההיכרות עוד לא נסרק לתיק' },
];
export const missingLabel = key => MISSING.find(m => m.key === key)?.label ?? key;

/** תנאי שעוד פתוח ומעכב את האישור לשיבוץ */
export const blockingConditions = a => (a.conditions ?? []).filter(c => c.status === 'open' && c.blocks !== 'none');
export const openConditions = a => (a.conditions ?? []).filter(c => c.status === 'open');
export const openRequests = a => (a.requests ?? []).filter(r => !r.doneAt);

/**
 * האם המועמד עומד בתנאים ל"מאושר לשיבוץ": התקבל (גם בתנאי), השתתף באסיפת ההיכרות, אין תנאי פתוח שמעכב, ולא נעצר ידנית.
 * @returns {{ ok: boolean, blockers: string[] }} blockers: למה לא, בעברית
 */
export function placementCheck(a) {
  const blockers = [];
  if (!['accepted', 'conditional'].includes(a.decision)) blockers.push('עוד לא התקבל');
  if (!a.assemblyAt) blockers.push('לא השתתף באסיפת ההיכרות');
  const open = blockingConditions(a);
  if (open.length) blockers.push(open.length === 1 ? `תנאי פתוח: ${open[0].text || 'תנאי'}` : `${open.length} תנאים פתוחים`);
  if (a.hold) blockers.push(a.holdNote ? `נעצר ידנית: ${a.holdNote}` : 'נעצר ידנית');
  return { ok: !blockers.length, blockers };
}

/**
 * השלב שמוצג בלוח, מחושב מהעובדות. a: מועמד בשמות camelCase (decision, grade, arrivedAt, assemblyAt, approvedAt, conditions, hold),
 * has: { questionnaire: boolean, recommendation: boolean }.
 */
export function deriveStage(a, has = {}) {
  if (['rejected', 'withdrawn', 'waitlist'].includes(a.decision)) return a.decision;
  const accepted = ['accepted', 'conditional'].includes(a.decision);
  if (accepted && a.approvedAt) return 'approved';
  if (accepted && a.assemblyAt) return 'assembly';
  if (accepted && a.arrivedAt) return 'arrived';
  if (a.decision === 'conditional' && openConditions(a).length) return 'conditional';
  if (accepted) return 'accepted';
  if (a.grade) return 'graded';
  if (has.questionnaire && has.recommendation) return 'ready';
  return 'applied';
}

/** כמה ימים המועמד ממתין לתשובה שלנו (null אם לא ממתין) */
export function waitingDays(a, now = new Date()) {
  if (!a.waitingSince) return null;
  return Math.max(0, Math.floor((now.getTime() - new Date(a.waitingSince).getTime()) / 86_400_000));
}

/** שם מלא לתצוגה: משפחה ואז פרטי, כמו במסד התלמידים */
export const applicantName = a => `${a.lastName ?? ''} ${a.firstName ?? ''}`.trim() || '(בלי שם)';

/** ההרשאות של המודול */
export const ADM_PERMS = { view: 'admissions.view', manage: 'admissions.manage', grade: 'admissions.grade' };
