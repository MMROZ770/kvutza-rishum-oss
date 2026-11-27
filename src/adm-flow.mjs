// קבלת תלמידים, חלק D: דירוג (תשע הדרגות וההצעה המחושבת), אסיפת ההיכרות (נוכחות, טלפון, טופס סרוק), והעברה של מועמד שהתקבל למסד התלמידים.
//
// דירוג: המשגיח קובע אחת מתשע הדרגות. המערכת מציעה דרגה (grade_hint) מתוך טבלת ההערכות שבהמלצה ומתוך "דגלים" בשאלון ובהמלצה,
//   ותמיד מסבירה איך חישבה. ההצעה היא רק הצעה. הכללים (משקל לכל שורה, ספים, כיול לישיבה) נשמרים בהגדרות המודול תחת gradeHint.
// אסיפה: בדלת מסמנים מי השתתף, מאשרים את הטלפון ומצלמים את טופס ההיכרות. כאן נקבעות רק העובדות (arrived_at, assembly_at, intro_file);
//   "מאושר לשיבוץ" מחושב ב־recompute (src/adm-core.mjs).
// העברה: מועמד שהתקבל נפתח כתלמיד רגיל דרך נתיב ההוספה הקיים (POST /api/students/create), אחרי בדיקת כפילות מול התלמידים הקיימים.
//   אין טבלת תלמידים שנייה: התיק של הקבלה נשאר כאן, ומקושר לתלמיד בשני הכיוונים (adm_applicants.student_id).
//
// אירועים שהחלק הזה שולח (ctx.emit): grade.set { grade, by } · arrived · assembly { value?, phone? } · placement.approved · intro.scanned { fileId } · handover { studentId }.
import { fullFirstName } from './names.mjs';   // round 15: the full first name ("מנחם מענדל", not "מ\"מ") when only the short one is stored
import { deflateSync } from 'node:zlib';
import { can, canAccessStudent } from './permissions.mjs';
import { audit } from './store.mjs';
import { newId } from './security.mjs';
import { usPhone, intlPhone, validEmail } from './phones.mjs';
import { localDate } from './schedule.mjs';
import { KVUTZA_YEARS } from './people.mjs';
import { savePhoto } from './student-records.mjs';
import { matchName } from '../public/name-match.mjs';
import { GRADES, placementCheck, applicantName } from '../public/adm-shared.mjs';

/** הדרגות שההצעה המחושבת יכולה להציע: תשע הדרגות א+ עד ג-. ד לא מוצעת לעולם: רק המשגיח קובע אותה. */
const HINT_GRADES = GRADES.slice(0, 9);
import { describeAnswers, inputItems, isEmpty, answerText } from '../public/adm-form-core.mjs';
import { fail, needAdm, admCan, admSettings, SETTINGS_KEY, needApplicant, applicantOut, logEvent, recompute, admAudit, normPhone, normName, phoneTail, normEmail, seasonTitle } from './adm-core.mjs';
import { definitionFor, fileFromDataUrl, saveFile, readFile, fileResult, FILE_LIMITS } from './adm-submissions.mjs';

// ===================================================================================================================
// הצעת הדרגה
// ===================================================================================================================

/**
 * ברירת המחדל של חישוב ההצעה. נבנתה לפי מה שההנהלה עשתה השנה בגיליון:
 * points: כמה נקודות (מתוך 100) שווה כל מקום בסולם ההערכה, מהטוב לחלש (בגיליון: 20 / 15 / 10 / 5 / 1 / 0 לכל שורה מתוך חמש).
 * weights: המשקל של כל שורה בטבלת ההערכות. חמש שורות הלימוד נספרות; שורות המידות מוצגות ואינן נספרות (0).
 * thresholds: הציון הקטן ביותר של כל אחת משמונה הדרגות הראשונות (א+ … ג); פחות מהאחרון = ג-.
 * flags: כמה דרגות כל "דגל" מוריד (0 = מוצג לידיעה בלבד). maxDrop: כמה דרגות לכל היותר מורידים כל הדגלים יחד.
 * perYeshiva: כיול לישיבה שהממליץ שלה מחמיר או מקל: { 'שם הישיבה': { shift: דרגות למעלה (+) או למטה (-), add: נקודות לציון } }.
 */
export const DEFAULT_HINT = Object.freeze({
  points: [100, 75, 50, 25, 5, 0],
  weights: { nigleh: 1, chassidus: 1, kima: 1, zmanim: 1, hasmada: 1, midos: 0, chassidish: 0, chaver: 0, levush: 0, devices: 0 },
  otherWeight: 0,
  thresholds: [100, 95, 89, 85, 78, 66, 60, 49],
  flags: { smartphone: 1, recSmartphone: 1, otherPlans: 1, fullDay: 1, devices: 1, period: 0 },
  maxDrop: 2,
  perYeshiva: {},
});
export const HINT_KEY = 'gradeHint';
/** הדגלים: מפתח, כותרת להגדרות */
export const HINT_FLAGS = [
  { key: 'smartphone', label: 'בשאלון: יש לו סמרטפון' },
  { key: 'otherPlans', label: 'בשאלון: מתכנן עיסוק נוסף חוץ מהלימוד' },
  { key: 'recSmartphone', label: 'בהמלצה: יש לו סמרטפון' },
  { key: 'fullDay', label: 'בהמלצה: לא מסוגל ללמוד כל היום' },
  { key: 'devices', label: 'בהמלצה: ציות לתקנון המכשירים אינו "לכתחילה"' },
  { key: 'period', label: 'בהמלצה: לא ממליצים על שנה מלאה' },
];

/** ההגדרות של ההצעה: מה שנשמר, מעל ברירת המחדל */
export function hintConfig(settings) {
  const saved = settings?.[HINT_KEY] && typeof settings[HINT_KEY] === 'object' ? settings[HINT_KEY] : {};
  return {
    points: Array.isArray(saved.points) && saved.points.length >= 2 ? saved.points : DEFAULT_HINT.points,
    weights: { ...DEFAULT_HINT.weights, ...(saved.weights ?? {}) },
    otherWeight: Number.isFinite(saved.otherWeight) ? saved.otherWeight : DEFAULT_HINT.otherWeight,
    thresholds: Array.isArray(saved.thresholds) && saved.thresholds.length === 8 ? saved.thresholds : DEFAULT_HINT.thresholds,
    flags: { ...DEFAULT_HINT.flags, ...(saved.flags ?? {}) },
    maxDrop: Number.isFinite(saved.maxDrop) ? saved.maxDrop : DEFAULT_HINT.maxDrop,
    perYeshiva: saved.perYeshiva && typeof saved.perYeshiva === 'object' ? saved.perYeshiva : {},
  };
}

/** בדיקה וניקוי של הגדרות ההצעה שנשלחו מהמסך. זורק 400 עם הסבר. */
export function cleanHintConfig(input) {
  const src = input && typeof input === 'object' ? input : null;
  if (!src) throw fail(400, 'לא נשלחו הגדרות');
  const num = (v, min, max, what) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || n < min || n > max) throw fail(400, `${what}: צריך מספר בין ${min} ל־${max}`); return n; };
  const out = {};
  if (src.points !== undefined) {
    if (!Array.isArray(src.points) || src.points.length < 2 || src.points.length > 12) throw fail(400, 'הנקודות לסולם: צריך בין 2 ל־12 ערכים');
    out.points = src.points.map(v => num(v, 0, 100, 'נקודות לסולם'));
  }
  if (src.weights !== undefined) {
    const entries = Object.entries(src.weights && typeof src.weights === 'object' ? src.weights : {}).slice(0, 40);
    out.weights = {};
    for (const [k, v] of entries) { if (!/^[\w-]{1,24}$/.test(k)) throw fail(400, 'מזהה שורה לא תקין'); out.weights[k] = num(v, 0, 10, 'משקל של שורה'); }
  }
  if (src.otherWeight !== undefined) out.otherWeight = num(src.otherWeight, 0, 10, 'משקל לשורה חדשה');
  if (src.thresholds !== undefined) {
    if (!Array.isArray(src.thresholds) || src.thresholds.length !== 8) throw fail(400, 'צריך סף לכל אחת משמונה הדרגות הראשונות');
    out.thresholds = src.thresholds.map(v => num(v, 0, 100, 'סף של דרגה'));
    if (out.thresholds.some((t, i) => i && t > out.thresholds[i - 1])) throw fail(400, 'הספים צריכים לרדת מדרגה לדרגה (א+ הגבוה ביותר)');
  }
  if (src.flags !== undefined) {
    out.flags = {};
    for (const f of HINT_FLAGS) if (src.flags?.[f.key] !== undefined) out.flags[f.key] = Math.round(num(src.flags[f.key], 0, 3, 'הורדה של דגל'));
  }
  if (src.maxDrop !== undefined) out.maxDrop = Math.round(num(src.maxDrop, 0, 8, 'הורדה מרבית'));
  if (src.perYeshiva !== undefined) {
    const entries = Object.entries(src.perYeshiva && typeof src.perYeshiva === 'object' ? src.perYeshiva : {});
    if (entries.length > 60) throw fail(400, 'יותר מדי ישיבות בכיול');
    out.perYeshiva = {};
    for (const [k, v] of entries) {
      const name = String(k).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!name) continue;
      const shift = Math.round(num(v?.shift ?? 0, -3, 3, 'כיול לישיבה (דרגות)'));
      const add = num(v?.add ?? 0, -30, 30, 'כיול לישיבה (נקודות)');
      if (shift || add) out.perYeshiva[name] = { shift, add };
    }
  }
  return out;
}

const CHOICE = new Set(['choice', 'select']);
const clip = (text, n = 90) => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const stepsText = n => (n === 1 ? 'דרגה אחת' : n === 2 ? 'שתי דרגות' : `${n} דרגות`);

/** טבלת ההערכות שבהמלצה: הפריט שהמזהה שלו rating, ואם אין, טבלת הדירוג הראשונה בטופס */
function ratingGrid(def) {
  const items = inputItems(def);
  return items.find(i => i.id === 'rating' && i.type === 'grid') ?? items.find(i => i.type === 'grid' && (i.scale ?? []).length >= 2 && (i.rows ?? []).length) ?? null;
}
/** השורות שדורגו בהמלצה אחת: [{ id, label, value, pos, of, points, weight }] (pos: המקום בסולם, 0 = הטוב ביותר) */
function ratingRows(def, answers, cfg) {
  const grid = ratingGrid(def);
  const value = grid ? answers?.[grid.id] : null;
  if (!grid || !value || typeof value !== 'object') return [];
  const scale = grid.scale ?? [];
  const n = scale.length;
  // לפי המקום בסולם ולא לפי המזהה: כך החישוב שורד שינוי של נוסח או של מזהים. סולם באורך אחר מזה שבהגדרות: מחולק שווה מ־100 עד 0.
  const pts = cfg.points.length === n ? cfg.points : scale.map((_, i) => Math.round(100 * (1 - i / (n - 1))));
  const rows = [];
  for (const r of grid.rows ?? []) {
    const pos = scale.findIndex(s => s.id === value[r.id]);
    if (pos < 0) continue;
    rows.push({ id: r.id, label: r.label, value: scale[pos].label, pos, of: n, points: pts[pos], weight: Number(cfg.weights[r.id] ?? cfg.otherWeight) || 0 });
  }
  return rows;
}

function findItem(def, { ids = [], label }) {
  const items = inputItems(def).filter(i => i.type !== 'grid');
  return items.find(i => ids.includes(i.id)) ?? (label ? items.find(i => label.test(i.label ?? '')) : null) ?? null;
}
function answerOf(def, answers, rule) {
  const item = findItem(def, rule);
  if (!item) return null;
  const value = answers?.[item.id];
  if (isEmpty(item, value)) return null;
  return { item, value, text: answerText(item, value) };
}
/** שאלה של כן / לא שבה "כן" הוא הדגל. מחזיר good | bad | soft (לא חד־משמעי) */
function judgeYesBad({ item, value, text }) {
  if (CHOICE.has(item.type) && value === 'no') return 'good';
  if (CHOICE.has(item.type) && value === 'yes') return 'bad';
  const t = normName(text);
  if (/^(לא ידוע|לא בטוח|ספק|אולי|יתכן|ייתכן)/.test(t)) return 'soft';
  if (/^(לא|אין|ללא|בלי|שום)(\s|$)/.test(t)) return 'good';
  if (/^(כן|יש)(\s|$)/.test(t)) return 'bad';
  return 'soft';
}
/** שאלה שהתשובה הטובה שלה היא הראשונה ברשימה (או נוסח מוכר). כל תשובה אחרת היא דגל. */
const judgeTop = good => ({ item, value, text }) => {
  if (good.test(normName(text))) return 'good';
  if (CHOICE.has(item.type)) return (item.options ?? [])[0]?.id === value ? 'good' : 'bad';
  return 'bad';
};
// כל כלל מחפש את השאלה לפי המזהה, ואם שונה, לפי מילים בנוסח שלה. שאלה שאינה בטופס: מדלגים בשקט.
const FLAG_RULES = [
  { key: 'smartphone', form: 'questionnaire', ids: ['smartphone'], label: /סמרטפון|סמארטפון/, judge: judgeYesBad,
    bad: () => 'בשאלון: יש לו סמרטפון מחוץ לישיבה', soft: t => `בשאלון, על סמרטפון: "${clip(t, 60)}"` },
  { key: 'otherPlans', form: 'questionnaire', ids: ['otherPlans'], label: /עיסוק נוסף|התעסקות/, judge: judgeYesBad,
    bad: () => 'בשאלון: מתכנן עיסוק נוסף חוץ מלימוד התורה', soft: t => `בשאלון, על עיסוק נוסף: "${clip(t, 60)}"` },
  { key: 'recSmartphone', form: 'recommendation', ids: ['smartphone'], label: /סמרטפון|סמארטפון/, judge: judgeYesBad,
    bad: () => 'בהמלצה: יש לו סמרטפון מחוץ לישיבה', soft: t => `בהמלצה, על סמרטפון: "${clip(t, 40)}"` },
  { key: 'fullDay', form: 'recommendation', ids: ['fullDay'], label: /ללמוד כל היום|מסוגל ללמוד/, judge: judgeTop(/^(כן|מסוגל ללמוד כל היום|מסוגל)$/),
    bad: t => `בהמלצה, מסוגל ללמוד כל היום: "${clip(t, 40)}"` },
  { key: 'devices', form: 'recommendation', ids: ['devices', 'devicesCompliance', 'tziyut'], label: /ציות/, judge: judgeTop(/^לכתחילה/),
    bad: t => `בהמלצה, ציות לתקנון המכשירים: "${clip(t, 40)}"` },
  { key: 'period', form: 'recommendation', ids: ['howLong', 'period'], label: /לכמה זמן/, judge: judgeTop(/שנה מלאה/),
    bad: t => `בהמלצה, לכמה זמן ממליצים: "${clip(t, 50)}"` },
];

function calibrationFor(cfg, names) {
  const texts = names.map(n => ` ${normName(n)} `).filter(t => t.trim());
  for (const [key, c] of Object.entries(cfg.perYeshiva ?? {})) {
    const k = normName(key);
    if (!k) continue;
    if (texts.some(t => t.includes(` ${k} `))) return { key, shift: Math.round(Number(c?.shift) || 0), add: Number(c?.add) || 0 };
  }
  return null;
}

/**
 * הצעת הדרגה למועמד אחד, עם ההסבר. פונקציה טהורה: אותו קלט נותן תמיד אותה תוצאה.
 * @param {{ questionnaire?: { def, answers } | null, recommendations?: { def, answers, yeshiva? }[], yeshiva?: string, yeshivaId?: string }} input
 * @param {object} cfg hintConfig(settings)
 * @returns {{ grade: string | null, score: number | null, base: string | null, reasons: string[], flags: { key, level: 'bad' | 'soft', text, steps }[],
 *   ratings: { id, label, value, pos, of, weight }[][], calibration: { key, shift, add } | null }}
 */
export function computeHint({ questionnaire = null, recommendations = [], yeshiva = '', yeshivaId = '' } = {}, cfg = DEFAULT_HINT) {
  const reasons = [];
  // ----- הדגלים -----
  const flags = [];
  const addFlag = (key, level, text) => {
    const steps = level === 'bad' ? Math.max(0, Math.round(Number(cfg.flags?.[key]) || 0)) : 0;
    const old = flags.find(f => f.key === key);
    if (old) { if (old.level === 'soft' && level === 'bad') Object.assign(old, { level, text, steps }); return; }
    flags.push({ key, level, text, steps });
  };
  for (const rule of FLAG_RULES) {
    const forms = rule.form === 'questionnaire' ? (questionnaire ? [questionnaire] : []) : recommendations;
    for (const f of forms) {
      const hit = answerOf(f.def, f.answers, rule);
      if (!hit) continue;
      const verdict = rule.judge(hit);
      if (verdict === 'bad') addFlag(rule.key, 'bad', rule.bad(hit.text));
      else if (verdict === 'soft' && rule.soft) addFlag(rule.key, 'soft', rule.soft(hit.text));
    }
  }
  // ----- ציון ההמלצה -----
  const ratings = [];
  const scores = [];
  let equal = false;
  const lows = [];
  const notes = [];
  for (const rec of recommendations) {
    const rows = ratingRows(rec.def, rec.answers, cfg);
    ratings.push(rows.map(r => ({ id: r.id, label: r.label, value: r.value, pos: r.pos, of: r.of, weight: r.weight })));
    if (!rows.length) continue;
    let total = rows.reduce((s, r) => s + r.weight, 0);
    let used = rows;
    if (!total) { equal = true; used = rows.map(r => ({ ...r, weight: 1 })); total = used.length; }     // אין משקל לאף שורה (טבלה אחרת): כל השורות שוות
    scores.push(used.reduce((s, r) => s + r.points * r.weight, 0) / total);
    for (const r of used) {
      if (r.weight > 0 && r.pos > 0) lows.push(r);
      else if (!r.weight && r.pos >= 2) notes.push(r);
      // ציות לתקנון המכשירים כשורה בטבלה (כך היה בטופס הראשון): לא בשתי הדרגות העליונות = דגל
      if ((r.id === 'devices' || /ציות|מכשירים/.test(r.label ?? '')) && r.pos >= 2) addFlag('devices', 'bad', `בהמלצה, ציות לתקנון המכשירים: "${clip(r.value, 40)}"`);
    }
  }
  if (!scores.length) {
    reasons.push(recommendations.length ? 'בהמלצה אין טבלת הערכות מלאה, ולכן אין הצעה.' : 'עוד לא התקבלה המלצה, ולכן אין הצעה.');
    for (const f of flags) reasons.push(`${f.text}.`);
    return { grade: null, score: null, base: null, reasons, flags, ratings, calibration: null };
  }
  const calibration = calibrationFor(cfg, [yeshiva, yeshivaId, ...recommendations.map(r => r.yeshiva)]);
  const raw = scores.reduce((s, x) => s + x, 0) / scores.length;
  const score = Math.round(Math.min(100, Math.max(0, raw + (calibration?.add ?? 0))));
  const at = cfg.thresholds.findIndex(t => score >= t);
  const baseIdx = at < 0 ? HINT_GRADES.length - 1 : at;
  reasons.push(`ציון ההמלצה: ${Math.round(raw)} מתוך 100${scores.length > 1 ? ` (ממוצע של ${scores.length} המלצות)` : ''}.`);
  if (equal) reasons.push('לשורות של טבלת ההערכות לא הוגדר משקל, ולכן כולן נספרו באותו משקל.');
  if (lows.length) {
    const list = [...lows].sort((a, b) => b.pos - a.pos || a.label.localeCompare(b.label, 'he')).slice(0, 5).map(r => `${r.label} (${r.value})`);
    reasons.push(`מה הוריד את הציון: ${list.join(' · ')}${lows.length > 5 ? ' ועוד' : ''}.`);
  } else reasons.push('כל השורות שנספרות קיבלו את ההערכה הגבוהה ביותר.');
  if (notes.length) reasons.push(`לא נספר בציון, לתשומת לב: ${notes.slice(0, 5).map(r => `${r.label} (${r.value})`).join(' · ')}.`);
  let idx = baseIdx;
  if (calibration) {
    const parts = [];
    if (calibration.add) parts.push(`${calibration.add > 0 ? 'תוספת' : 'הפחתה'} של ${Math.abs(calibration.add)} נקודות (הציון אחרי הכיול: ${score})`);
    if (calibration.shift) { idx -= calibration.shift; parts.push(`${stepsText(Math.abs(calibration.shift))} ${calibration.shift > 0 ? 'למעלה' : 'למטה'}`); }
    reasons.push(`כיול לישיבה "${calibration.key}": ${parts.join(', ')}.`);
  }
  idx = Math.min(HINT_GRADES.length - 1, Math.max(0, idx));
  const base = HINT_GRADES[idx];
  reasons.push(`לפי הציון${calibration ? ' והכיול' : ''}: ${base}.`);
  const want = flags.reduce((s, f) => s + f.steps, 0);
  const drop = Math.min(want, Math.max(0, Math.round(Number(cfg.maxDrop) || 0)));
  for (const f of flags) reasons.push(f.steps ? `${f.text}: ${stepsText(f.steps)} למטה.` : `${f.text} (לידיעה, לא משנה את ההצעה).`);
  if (want > drop) reasons.push(`הדגלים מורידים יחד ${stepsText(drop)} לכל היותר.`);
  const grade = HINT_GRADES[Math.min(HINT_GRADES.length - 1, idx + drop)];
  return { grade, score, base, reasons, flags, ratings, calibration };
}

// ----- טעינת הטפסים של מועמדים, לחישוב ולהצגה -----
/** הטפסים שנשלחו ושויכו למועמדים: Map(applicantId → { questionnaires: [], recommendations: [] }), כל טופס עם ההגדרה שבה מולא */
async function loadForms(db, { season = null, ids = null }) {
  const rows = (await db.query(`SELECT s.id, s.form_id, s.form_version, s.answers, s.ident, s.applicant_id, s.submitted_at, s.source, f.kind, f.title
    FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id JOIN adm_applicants a ON a.id = s.applicant_id
    WHERE s.status = 'submitted' AND ${ids ? 'a.id = ANY($1)' : 'a.season = $1 AND a.merged_into IS NULL'} ORDER BY s.submitted_at, s.id`, [ids ?? season])).rows;
  const out = new Map();
  for (const r of rows) {
    if (r.kind !== 'applicant' && r.kind !== 'recommendation') continue;
    const def = await definitionFor(db, r.form_id, r.form_version);
    if (!def) continue;
    if (!out.has(r.applicant_id)) out.set(r.applicant_id, { questionnaires: [], recommendations: [] });
    out.get(r.applicant_id)[r.kind === 'applicant' ? 'questionnaires' : 'recommendations'].push({ id: r.id, def, answers: r.answers ?? {}, ident: r.ident ?? {},
      submittedAt: r.submitted_at, source: r.source, title: r.title, version: r.form_version, yeshiva: r.ident?.recYeshiva ?? '' });
  }
  return out;
}
const hintOf = (a, forms, cfg) => computeHint({ questionnaire: forms?.questionnaires.at(-1) ?? null, recommendations: forms?.recommendations ?? [], yeshiva: a.yeshiva ?? '', yeshivaId: a.yeshivaId ?? '' }, cfg);
const storedHint = h => ({ grade: h.grade, score: h.score, reasons: h.reasons, flags: h.flags });
/** JSON עם מפתחות ממוינים: jsonb מחזיר את המפתחות בסדר משלו, ולכן משווים כך */
const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));

/**
 * חישוב ושמירה של ההצעה (grade_hint, וההסבר ב־details.gradeHint) למועמדים. נשמר רק מה שהשתנה.
 * @returns {Promise<number>} כמה מועמדים עודכנו
 */
export async function refreshHints(db, { season = null, ids = null, applicants = null, forms = null, cfg = null } = {}) {
  const list = applicants ?? (await db.query(`SELECT * FROM adm_applicants WHERE ${ids ? 'id = ANY($1)' : 'season = $1'} AND merged_into IS NULL`, [ids ?? season])).rows.map(applicantOut);
  if (!list.length) return 0;
  const config = cfg ?? hintConfig(await admSettings(db));
  const all = forms ?? await loadForms(db, ids ? { ids } : { season });
  const changed = [];
  for (const a of list) {
    const h = storedHint(hintOf(a, all.get(a.id), config));
    if ((a.gradeHint ?? null) === h.grade && canon(a.details?.gradeHint ?? null) === canon(h)) continue;
    changed.push([a.id, h.grade, JSON.stringify(h)]);
  }
  for (let i = 0; i < changed.length; i += 200) {
    const part = changed.slice(i, i + 200);
    await db.query(`UPDATE adm_applicants a SET grade_hint = v.hint, details = jsonb_set(COALESCE(a.details, '{}'::jsonb), '{gradeHint}', v.detail::jsonb, true)
      FROM (SELECT unnest($1::text[]) AS id, unnest($2::text[]) AS hint, unnest($3::text[]) AS detail) v WHERE a.id = v.id`, [part.map(c => c[0]), part.map(c => c[1]), part.map(c => c[2])]);
  }
  return changed.length;
}

// ===================================================================================================================
// שיוך סריקות לפי שם הקובץ
// ===================================================================================================================
const fileBase = name => String(name ?? '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{1,6}$/i, '');
const nameWords = text => normName(String(text ?? '').replace(/[\d_()[\]{}+#]/g, ' ')).split(' ').filter(w => w.length >= 2);

/**
 * למי שייכת סריקה, לפי שם הקובץ: מספר הפנייה בתחילת השם ("1042.pdf", "1042 כהן.jpg", "מס 1042"), או השם של המועמד בתוך שם הקובץ.
 * @param {string} filename @param {{ id, no, firstName, lastName, nickname }[]} applicants
 * @returns {{ applicant?: object, by?: 'number' | 'name', reason?: 'none' | 'ambiguous', candidates?: object[] }}
 */
export function matchScanName(filename, applicants) {
  const base = fileBase(filename);
  const m = /^\s*(?:#|no\.?|מס['׳]?|מספר)?\s*(\d{3,7})(?!\d)/i.exec(base);
  if (m) {
    const hit = applicants.filter(a => Number(a.no) === Number(m[1]));
    if (hit.length === 1) return { applicant: hit[0], by: 'number' };
  }
  const words = new Set(nameWords(base));
  if (words.size < 2) return { reason: 'none' };
  const hits = applicants.filter(a => {
    const last = nameWords(a.lastName), first = nameWords(a.firstName);
    return last.length && first.length && [...last, ...first].every(w => words.has(w));
  });
  if (hits.length === 1) return { applicant: hits[0], by: 'name' };
  if (hits.length > 1) return { reason: 'ambiguous', candidates: hits.slice(0, 6) };
  // כתיב קרוב (אות חסרה, כינוי): רק כשיש מועמד אחד ברור
  const fuzzy = matchName([...words].join(' '), applicants, { limit: 3, min: 0.86 });
  if (fuzzy.length && (fuzzy.length === 1 || fuzzy[0].score - fuzzy[1].score >= 0.08)) {
    const a = applicants.find(x => String(x.id) === fuzzy[0].studentId);
    if (a) return { applicant: a, by: 'name' };
  }
  if (fuzzy.length > 1) return { reason: 'ambiguous', candidates: fuzzy.map(f => applicants.find(x => String(x.id) === f.studentId)).filter(Boolean) };
  return { reason: 'none' };
}

// ===================================================================================================================
// כפילות מול תלמידים קיימים
// ===================================================================================================================
const DUP_TEXT = { 'birth-name': 'אותו תאריך לידה ושם דומה', phone: 'אותו מספר טלפון', email: 'אותה כתובת מייל', name: 'אותו שם, ואין תאריך לידה להשוואה' };
const tail = v => { const t = phoneTail(v); return t.length >= 7 ? t : ''; };

/**
 * תלמידים קיימים שנראים אותו אדם כמו המועמד. אחים חולקים טלפון ומייל של ההורים, ולכן פרטי ההורים לא נבדקים כלל,
 * וטלפון או מייל זהים של התלמיד עצמו אינם כפילות כשגם תאריך הלידה וגם השם שונים.
 * @param {object} a מועמד (camelCase) @param {object[]} students שורות מטבלת students (snake_case, birth_date כטקסט)
 * @returns {{ id, name, studentNo, reason, text }[]} מהחזק לחלש
 */
export function findDuplicates(a, students) {
  const full = `${a.lastName ?? ''} ${a.firstName ?? ''}`.trim();
  if (!full) return [];
  const parents = new Set([a.fatherPhone, a.motherPhone].map(tail).filter(Boolean));
  const myPhones = new Set([a.phone, a.assemblyPhone].map(tail).filter(t => t && !parents.has(t)));
  const parentMails = new Set([a.fatherEmail, a.motherEmail].map(normEmail).filter(Boolean));
  const myEmail = normEmail(a.email);
  const scores = new Map(matchName(full, students, { limit: 40, min: 0.5 }).map(m => [m.studentId, m.score]));
  const out = [];
  for (const s of students) {
    const score = scores.get(String(s.id)) ?? 0;
    const sBirth = s.birth_date ? String(s.birth_date).slice(0, 10) : null;
    const bothBirth = !!(a.birthDate && sBirth);
    const other = bothBirth && a.birthDate !== sBirth && score < 0.75;           // תאריך לידה אחר וגם שם אחר: אדם אחר (אח, למשל)
    let reason = null;
    if (bothBirth && a.birthDate === sBirth && score >= 0.6) reason = 'birth-name';
    else if (!other && [s.phone, s.phone_alt].map(tail).some(t => t && myPhones.has(t))) reason = 'phone';
    else if (!other && myEmail && !parentMails.has(myEmail) && normEmail(s.email) === myEmail) reason = 'email';
    else if (!bothBirth && score >= 0.95) reason = 'name';
    if (reason) out.push({ id: s.id, name: `${s.last_name ?? ''} ${(s.first_name_full || fullFirstName(s.first_name ?? ''))}`.trim(), studentNo: s.student_no ?? null, reason, text: DUP_TEXT[reason], score });
  }
  const order = ['birth-name', 'phone', 'email', 'name'];
  return out.sort((x, y) => order.indexOf(x.reason) - order.indexOf(y.reason) || y.score - x.score).map(({ score, ...d }) => d);
}

// ===================================================================================================================
// החלק עצמו
// ===================================================================================================================
const SEASON = /^[\w-]{1,12}$/;
const INTRO_CATEGORY = 'טופס היכרות (תקנון)';
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SYSTEM = Object.freeze({ id: 'system', name: 'המערכת', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map(), scopeAll: true });
const isAccepted = a => ['accepted', 'conditional'].includes(a.decision);
const samePhone = (a, b) => !!tail(a) && tail(a) === tail(b);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => { if (!ISO_DATE.test(d ?? '')) return false; const t = new Date(`${d}T12:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
/** פרטי קשר וזיהוי שאינם נדרשים לדירוג: לא מוצגים במסך הדירוג */
const IDENT_ROLES = new Set(['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherPhone', 'motherPhone', 'fatherEmail', 'motherEmail',
  'city', 'country', 'photo', 'recName', 'recRole', 'recYeshiva', 'recPhone', 'recEmail']);
const HIDDEN_TYPES = new Set(['consent', 'photo', 'file', 'phone', 'email']);

export function admFlow(ctx) {
  const { db, cipher } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());
  const inflight = new Set();          // העברות למסד התלמידים שרצות עכשיו (מפני לחיצה כפולה או שני אירועים יחד)

  const seasonParam = async url => {
    const settings = await admSettings(db);
    const season = url.searchParams.get('season') || settings.season;
    if (!SEASON.test(season)) throw fail(400, 'מחזור לא תקין');
    return { settings, season };
  };
  const idParam = (url, name = 'id') => {
    const id = String(url.searchParams.get(name) ?? '').trim();
    if (!id || id.length > 80) throw fail(400, 'חסר מזהה');
    return id;
  };
  const bodyId = (body, name = 'id') => {
    const id = typeof body?.[name] === 'string' ? body[name].trim() : '';
    if (!id || id.length > 80) throw fail(400, 'חסר מזהה');
    return id;
  };
  const live = async id => {
    const a = await needApplicant(db, id);
    if (a.mergedInto) throw fail(409, 'התיק הזה מוזג לתיק אחר');
    return a;
  };
  const userNames = async ids => {
    const list = [...new Set(ids.filter(Boolean))];
    if (!list.length) return {};
    return Object.fromEntries((await db.query('SELECT id, display_name FROM users WHERE id = ANY($1)', [list])).rows.map(r => [r.id, r.display_name]));
  };
  const byName = (names, id) => (id === 'auto' ? 'אוטומטית' : names[id] ?? null);

  // ===== דירוג =====
  const gradeRow = (a, forms, cfg, names = {}) => {
    const h = hintOf(a, forms, cfg);
    const quests = forms?.questionnaires.length ?? 0;
    const recs = forms?.recommendations.length ?? 0;
    return { id: a.id, no: Number(a.no), firstName: a.firstName, lastName: a.lastName, nickname: a.nickname, yeshiva: a.yeshiva, city: a.city, birthDate: a.birthDate, photoFile: a.photoFile,
      stage: a.stage, grade: a.grade, gradeNote: a.gradeNote, gradedAt: a.gradedAt, gradedBy: byName(names, a.gradedBy),
      quests, recs, ready: quests > 0 && recs > 0,
      hint: { grade: h.grade, score: h.score, base: h.base, reasons: h.reasons, flags: h.flags.map(f => ({ level: f.level, text: f.text, steps: f.steps })) },
      ratings: h.ratings.map(rows => rows.map(r => ({ l: r.label, v: r.value, p: r.pos, n: r.of, w: r.weight > 0 ? 1 : 0 }))) };
  };
  /** התשובות שרלוונטיות לדירוג: בלי פרטי זיהוי וקשר, בלי אישורים וקבצים, ובלי תשובות רגישות */
  const contentAnswers = (def, answers) => {
    const grid = ratingGrid(def);
    return describeAnswers(def, answers, { onlyAnswered: true })
      .filter(x => !x.sensitive && !IDENT_ROLES.has(x.role) && !HIDDEN_TYPES.has(x.type) && x.id !== grid?.id)
      .map(x => ({ id: x.id, section: x.section, label: x.label, text: x.text, type: x.type, value: x.value, role: x.role, empty: false, sensitive: false }));
  };

  async function setGrade(me, id, { grade, note }) {
    const result = await db.tx(async q => {
      const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw fail(404, 'המועמד לא נמצא');
      const a = applicantOut(row);
      if (a.mergedInto) throw fail(409, 'התיק הזה מוזג לתיק אחר');
      const nextGrade = grade === undefined ? a.grade : grade;
      const nextNote = note === undefined ? a.gradeNote : note;
      const gradeChanged = nextGrade !== a.grade;
      if (!gradeChanged && (nextNote ?? null) === (a.gradeNote ?? null)) return { a, changed: false };
      const at = now();
      await q.query('UPDATE adm_applicants SET grade = $2, grade_note = $3, graded_by = $4, graded_at = $5, updated_at = now() WHERE id = $1',
        [id, nextGrade, nextNote, gradeChanged ? (nextGrade ? me.id : null) : row.graded_by, gradeChanged ? (nextGrade ? at : null) : row.graded_at]);
      await logEvent(q, id, gradeChanged ? 'grade.set' : 'grade.note', { grade: nextGrade, from: a.grade, note: nextNote ?? '', hint: a.gradeHint }, { userId: me.id });
      await admAudit(q, me, 'grade', id, { grade: nextGrade, note: nextNote ?? null }, { grade: a.grade, note: a.gradeNote ?? null });
      return { a, changed: true, gradeChanged, grade: nextGrade };
    });
    if (!result.changed) return { ok: true, unchanged: true, applicant: brief(result.a) };
    const after = await recompute(db, id, { now, userId: me.id });
    if (result.gradeChanged) await ctx.emit('grade.set', id, { grade: result.grade, by: me.id });
    const fresh = await needApplicant(db, id);
    return { ok: true, applicant: { ...brief(fresh), stage: after?.stage ?? fresh.stage, gradedBy: (await userNames([fresh.gradedBy]))[fresh.gradedBy] ?? null } };
  }
  const brief = a => ({ id: a.id, no: Number(a.no), grade: a.grade, gradeNote: a.gradeNote, gradedAt: a.gradedAt, gradeHint: a.gradeHint, stage: a.stage });

  // ===== אסיפה =====
  const assemblyRow = a => ({ id: a.id, no: Number(a.no), firstName: a.firstName, lastName: a.lastName, nickname: a.nickname, yeshiva: a.yeshiva, photoFile: a.photoFile,
    decision: a.decision, stage: a.stage, accepted: isAccepted(a), phone: a.phone, arrivedAt: a.arrivedAt, assemblyAt: a.assemblyAt, assemblyPhone: a.assemblyPhone,
    phoneDiffers: !!a.assemblyPhone && !!a.phone && !samePhone(a.phone, a.assemblyPhone), introFile: a.introFile, approvedAt: a.approvedAt, hold: !!a.hold,
    blockers: a.assemblyAt && !a.approvedAt ? placementCheck(a).blockers : [], studentId: a.studentId });
  const searcher = text => {
    const words = normName(text).split(' ').filter(Boolean);
    if (!words.length) return () => true;
    return a => { const hay = `${normName(`${a.lastName} ${a.firstName} ${a.nickname ?? ''} ${a.yeshiva ?? ''}`)} ${a.no}`; return words.every(w => hay.includes(w)); };
  };
  const seasonApplicants = async season => (await db.query('SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL ORDER BY last_name, first_name, no', [season])).rows.map(applicantOut);
  const trayOf = async () => (await db.query(`SELECT id, filename, mime, size, created_at FROM adm_files WHERE kind = 'intro' AND applicant_id IS NULL ORDER BY created_at, filename, id`)).rows
    .map(r => ({ id: r.id, filename: r.filename, mime: r.mime, size: Number(r.size), createdAt: r.created_at }));

  /** עותק של הטופס הסרוק במסמכי התלמיד (פנימי, מוצפן). פעם אחת לכל קובץ. מחזיר את מזהה המסמך, או null. */
  async function copyIntro(q, a, fileId, studentId, by) {
    const flow = { ...(a.details?.flow ?? {}) };
    const done = { ...(flow.introDocs ?? {}) };
    if (!fileId || done[fileId]) return null;
    const file = await readFile(q, fileId);
    if (!file || file.kind !== 'intro') return null;
    const docId = `doc-${newId(10)}`;
    await q.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain, bytes_enc, created_by) VALUES ($1,$2,$3,$4,'internal',$5,$6,NULL,$7,$8)`,
      [docId, studentId, INTRO_CATEGORY, INTRO_CATEGORY, file.mime, file.bytes.length, cipher.encryptBytes(file.bytes), by]);
    await audit(q, { userId: by, action: 'document.upload', entity: 'document', entityId: docId, after: { studentId, title: INTRO_CATEGORY, visibility: 'internal', category: INTRO_CATEGORY, source: 'admissions', applicantId: a.id } });
    done[fileId] = docId;
    flow.introDocs = done;
    a.details = { ...(a.details ?? {}), flow };
    await q.query(`UPDATE adm_applicants SET details = jsonb_set(COALESCE(details, '{}'::jsonb), '{flow}', $2::jsonb, true) WHERE id = $1`, [a.id, JSON.stringify(flow)]);
    return docId;
  }
  const setFlow = (q, a, patch) => {
    const flow = { ...(a.details?.flow ?? {}), ...patch };
    for (const k of Object.keys(flow)) if (flow[k] == null) delete flow[k];
    a.details = { ...(a.details ?? {}), flow };
    return q.query(`UPDATE adm_applicants SET details = jsonb_set(COALESCE(details, '{}'::jsonb), '{flow}', $2::jsonb, true) WHERE id = $1`, [a.id, JSON.stringify(flow)]);
  };

  /** קובץ סרוק נקשר למועמד כטופס ההיכרות שלו. אם המועמד כבר תלמיד, הטופס מועתק גם למסמכים שלו. */
  async function attachIntro(q, me, applicantId, fileId, { by = 'given', filename = '' } = {}) {
    const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [applicantId])).rows[0];
    if (!row) throw fail(404, 'המועמד לא נמצא');
    const a = applicantOut(row);
    await q.query('UPDATE adm_files SET applicant_id = $2 WHERE id = $1', [fileId, applicantId]);
    await q.query('UPDATE adm_applicants SET intro_file = $2, updated_at = now() WHERE id = $1', [applicantId, fileId]);
    await logEvent(q, applicantId, 'intro.scanned', { fileId, filename, by, replaced: a.introFile && a.introFile !== fileId ? a.introFile : null }, { userId: me.id });
    const docId = a.studentId ? await copyIntro(q, a, fileId, a.studentId, me.id) : null;
    return { a, docId };
  }
  async function afterIntro(me, applicantId, fileId) {
    await recompute(db, applicantId, { now, userId: me.id });
    await ctx.emit('intro.scanned', applicantId, { fileId });
  }

  // ===== העברה למסד התלמידים =====
  // A user may see only the students of his groups and classes (canAccessStudent). The duplicate check, "link to an existing
  // student" and the student-card summary must never reveal names, ids or the existence of students outside his scope.
  // SYSTEM (the automatic hand-over) and admin/manager have full scope, so for them nothing is filtered.
  const loadStudents = async (me = SYSTEM) => {
    const rows = (await db.query(`SELECT id, last_name, first_name, first_name_full, nickname, birth_date::text AS birth_date, phone, phone_alt, email, student_no, group_id
      FROM students WHERE deleted_at IS NULL AND purged_at IS NULL`)).rows;
    if (rows.every(s => canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: [] }))) return rows;   // full scope: no class lookup needed
    const classes = new Map();
    for (const r of (await db.query('SELECT student_id, class_id FROM class_members')).rows) { if (!classes.has(r.student_id)) classes.set(r.student_id, []); classes.get(r.student_id).push(r.class_id); }
    return rows.filter(s => canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: classes.get(s.id) ?? [] }));
  };
  /** Whether the user may access one student (exists, not deleted, inside his scope). Out of scope is answered exactly like "not found". */
  async function studentInScope(me, studentId) {
    const s = (await db.query('SELECT id, group_id FROM students WHERE id = $1 AND deleted_at IS NULL AND purged_at IS NULL', [studentId])).rows[0];
    if (!s) return false;
    const classIds = (await db.query('SELECT class_id FROM class_members WHERE student_id = $1', [studentId])).rows.map(r => r.class_id);
    return canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds });
  }
  const seasonYear = (settings, season) => { const y = settings.seasons?.find(s => s.id === season)?.kvutzaYear; return KVUTZA_YEARS.includes(y) ? y : null; };

  /** הפרטים של התלמיד החדש, מתוך התיק של המועמד */
  async function studentInput(a, opts) {
    const parents = new Set([a.fatherPhone, a.motherPhone].map(tail).filter(Boolean));
    // הטלפון שנמסר באסיפה קודם (בדרך כלל המספר האמריקאי החדש), אחריו הטלפון שבתיק, ואחריהם שאר המספרים שאינם של ההורים
    const own = [];
    for (const p of [a.assemblyPhone, a.phone, ...(a.phones ?? [])]) {
      const e = intlPhone(p);
      if (e && !parents.has(tail(e)) && !own.some(x => samePhone(x, e))) own.push(e);
    }
    const us = own.find(p => usPhone(p)) ?? null;
    const alt = own.find(p => p !== us) ?? null;
    const input = { lastName: a.lastName, firstNameFull: a.firstName, nickname: a.nickname, birthDate: a.birthDate, phone: us, phoneAlt: alt,
      email: validEmail(a.email) ? a.email : null, yeshivaId: a.yeshivaId || null, kvutzaYear: opts.kvutzaYear, groupId: opts.groupId, status: opts.status, enrolledOn: opts.enrolledOn,
      family: { father: a.fatherName, mother: a.motherName, fatherPhone: a.fatherPhone, motherPhone: a.motherPhone, fatherEmail: a.fatherEmail, motherEmail: a.motherEmail, city: a.city, country: a.country } };
    for (const k of Object.keys(input)) if (input[k] == null || input[k] === '') delete input[k];
    for (const k of Object.keys(input.family)) if (input.family[k] == null || input.family[k] === '') delete input.family[k];
    let bigPhoto = null;
    if (a.photoFile) {
      const f = await readFile(db, a.photoFile);
      if (f && PHOTO_TYPES.has(f.mime)) {
        if (f.bytes.length <= 1_500_000) input.photo = { full: `data:${f.mime};base64,${f.bytes.toString('base64')}` };
        else bigPhoto = { mime: f.mime, bytes: f.bytes };       // גדולה מהמותר בנתיב ההוספה: נשמרת מיד אחריו
      }
    }
    return { input, bigPhoto };
  }
  /** שדות רשות שנתיב ההוספה דחה (מייל או טלפון לא תקינים, ישיבה שנמחקה): מוותרים עליהם ולא על התלמיד */
  const OPTIONAL = { phone: 'phone', phoneAlt: 'phoneAlt', email: 'email', yeshivaId: 'yeshivaId', kvutzaYear: 'kvutzaYear', photo: 'photo', birthDate: 'birthDate',
    fatherPhone: 'family.fatherPhone', motherPhone: 'family.motherPhone', fatherEmail: 'family.fatherEmail', motherEmail: 'family.motherEmail' };
  async function createStudent(me, input) {
    const call = async body => (await ctx.routes['POST /api/students/create']({ me, body: { students: [body], source: 'manual' } })).results[0];
    let r = await call(input);
    const dropped = [];
    if (!r.ok && r.errors?.length && r.errors.every(e => OPTIONAL[e.field])) {
      const next = { ...input, family: { ...(input.family ?? {}) } };
      for (const e of r.errors) { const path = OPTIONAL[e.field]; if (path.startsWith('family.')) delete next.family[path.slice(7)]; else delete next[path]; dropped.push(e.reason); }
      r = await call(next);
    }
    return { ...r, dropped };
  }

  /**
   * העברה של מועמד אחד. force: לפתוח תלמיד חדש גם כשנמצא תלמיד דומה. linkTo: לקשר לתלמיד קיים במקום לפתוח חדש.
   * auto: העברה אוטומטית לפי ההגדרה (בלי משתמש). students: רשימת התלמידים לבדיקת הכפילות (נטענת אם לא נמסרה).
   */
  async function handOne(me, id, opts, { force = false, linkTo = null, auto = false, students = null, trigger = null } = {}) {
    if (inflight.has(id)) return { id, ok: false, error: 'ההעברה של המועמד הזה כבר מתבצעת' };
    inflight.add(id);
    try {
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
      if (!a) return { id, ok: false, error: 'המועמד לא נמצא' };
      const name = applicantName(a);
      if (a.studentId) return { id, ok: true, already: true, studentId: a.studentId, name };
      if (a.mergedInto) return { id, ok: false, name, error: 'התיק הזה מוזג לתיק אחר' };
      if (!isAccepted(a)) return { id, ok: false, name, error: 'רק מועמד שהתקבל עובר למסד התלמידים' };
      if (!String(a.lastName ?? '').trim() || !String(a.firstName ?? '').trim()) return { id, ok: false, name, error: 'חסר שם פרטי או שם משפחה בתיק' };
      const by = auto ? 'auto' : me.id;
      const actor = auto ? { actor: 'system', userId: null } : { userId: me.id };

      // ----- קישור לתלמיד קיים -----
      if (linkTo) {
        const s = (await db.query('SELECT id, last_name, first_name, student_no FROM students WHERE id = $1 AND deleted_at IS NULL', [linkTo])).rows[0];
        if (!s || !(await studentInScope(me, linkTo))) return { id, ok: false, name, error: 'התלמיד לא נמצא' };   // outside the user's scope = not found
        const taken = (await db.query('SELECT id FROM adm_applicants WHERE student_id = $1 AND id <> $2 LIMIT 1', [linkTo, id])).rows[0];
        if (taken) return { id, ok: false, name, error: 'התלמיד הזה כבר מקושר לתיק קבלה אחר' };
        const linked = await db.tx(async q => {
          const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
          if (row.student_id) return false;
          const cur = applicantOut(row);
          await q.query('UPDATE adm_applicants SET student_id = $2, handed_at = $3, handed_by = $4, updated_at = now() WHERE id = $1', [id, s.id, now(), by]);
          await setFlow(q, cur, { blocked: null });
          await copyIntro(q, cur, cur.introFile, s.id, auto ? SYSTEM.id : me.id);
          await logEvent(q, id, 'handover', { studentId: s.id, studentNo: s.student_no, linked: true }, actor);
          await admAudit(q, auto ? null : me, 'handover', id, { studentId: s.id, linked: true });
          return true;
        });
        if (linked) { await recompute(db, id, { now, userId: auto ? null : me.id }); ctx.afterWrite?.(); await ctx.emit('handover', id, { studentId: s.id, linked: true }); }
        return { id, ok: true, linked: true, studentId: s.id, studentNo: s.student_no, name };
      }

      // ----- בדיקת כפילות -----
      if (!force) {
        const dups = findDuplicates(a, students ?? await loadStudents(me));
        if (dups.length) {
          if (auto) {
            const known = a.details?.flow?.blocked;
            if (known?.studentId !== dups[0].id) {
              await db.tx(async q => {
                await setFlow(q, a, { blocked: { studentId: dups[0].id, name: dups[0].name, studentNo: dups[0].studentNo, text: dups[0].text, at: now().toISOString() } });
                await logEvent(q, id, 'handover.blocked', { studentId: dups[0].id, name: dups[0].name, text: dups[0].text, trigger }, { actor: 'system' });
              });
            }
          }
          return { id, ok: false, name, duplicateOf: dups[0], duplicates: dups.slice(0, 5) };
        }
      }

      // ----- תפיסה: שתי בקשות יחד לא יפתחו שני תלמידים -----
      const stamp = now();
      const claim = await db.query(`UPDATE adm_applicants SET handed_at = $2, handed_by = $3 WHERE id = $1 AND student_id IS NULL AND (handed_at IS NULL OR handed_at < $4) RETURNING id`,
        [id, stamp, by, new Date(stamp.getTime() - 120_000)]);
      if (!claim.rows.length) return { id, ok: false, name, error: 'ההעברה של המועמד הזה כבר מתבצעת' };
      let made;
      let bigPhoto = null;
      try {
        const built = await studentInput(a, opts);
        bigPhoto = built.bigPhoto;
        made = await createStudent(auto ? SYSTEM : me, built.input);
      } catch (error) {
        await db.query('UPDATE adm_applicants SET handed_at = NULL, handed_by = NULL WHERE id = $1 AND student_id IS NULL', [id]);
        throw error;
      }
      if (!made.ok) {
        await db.query('UPDATE adm_applicants SET handed_at = NULL, handed_by = NULL WHERE id = $1 AND student_id IS NULL', [id]);
        return { id, ok: false, name, error: (made.errors ?? []).map(e => e.reason).join(' · ') || 'פתיחת התלמיד נכשלה' };
      }
      const docId = await db.tx(async q => {
        const cur = applicantOut((await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0]);
        await q.query('UPDATE adm_applicants SET student_id = $2, handed_at = $3, handed_by = $4, updated_at = now() WHERE id = $1', [id, made.id, stamp, by]);
        await setFlow(q, cur, { blocked: null });
        if (bigPhoto) await savePhoto(q, made.id, { mime: bigPhoto.mime, bytes: bigPhoto.bytes, thumb: null }, auto ? SYSTEM.id : me.id);
        const doc = await copyIntro(q, cur, cur.introFile, made.id, auto ? SYSTEM.id : me.id);
        await logEvent(q, id, 'handover', { studentId: made.id, studentNo: made.studentNo, auto, trigger, forced: force || undefined, dropped: made.dropped.length ? made.dropped : undefined }, actor);
        await admAudit(q, auto ? null : me, 'handover', id, { studentId: made.id, studentNo: made.studentNo, auto, forced: force });
        return doc;
      });
      students?.push({ id: made.id, last_name: a.lastName, first_name: a.firstName, first_name_full: a.firstName, birth_date: a.birthDate, phone: null, phone_alt: null, email: a.email, student_no: made.studentNo });
      await recompute(db, id, { now, userId: auto ? null : me.id });
      ctx.afterWrite?.();
      await ctx.emit('handover', id, { studentId: made.id });
      return { id, ok: true, studentId: made.id, studentNo: made.studentNo, name, introCopied: !!docId, dropped: made.dropped };
    } finally { inflight.delete(id); }
  }

  /** העברה אוטומטית לפי ההגדרה: כשהמועמד הגיע (והתקבל), או כשאושר לשיבוץ. רק כשבדיקת הכפילות נקייה. */
  async function autoHandover(kind, applicantId) {
    const settings = await admSettings(db);
    if (settings.handover !== 'arrived' && settings.handover !== 'approved') return null;
    const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [applicantId])).rows[0]);
    if (!a || a.studentId || a.mergedInto || !isAccepted(a)) return null;
    if (settings.handover === 'arrived' ? !a.arrivedAt : !a.approvedAt) return null;
    const opts = { groupId: null, kvutzaYear: seasonYear(settings, a.season), status: 'trial', enrolledOn: localDate(now()) };
    return handOne(SYSTEM, applicantId, opts, { auto: true, trigger: kind });
  }

  const routes = {
    // ================================================================= דירוג
    /**
     * התור של המדרג. filter: ungraded (ברירת מחדל: יש שאלון והמלצה, ואין דרגה) · partial (אין דרגה וחסר טופס) · graded · all.
     * כל שורה: זיהוי, תמונה, ההצעה עם ההסבר, פס ההערכות והדגלים. הטפסים עצמם: GET /api/admissions/grade/forms.
     */
    'GET /api/admissions/grade/queue': async ({ me, url }) => {
      needAdm(me, 'grade');
      const { settings, season } = await seasonParam(url);
      const filter = url.searchParams.get('filter') || 'ungraded';
      if (!['ungraded', 'partial', 'graded', 'all'].includes(filter)) throw fail(400, 'סינון לא מוכר');
      const yeshiva = url.searchParams.get('yeshiva');
      const cfg = hintConfig(settings);
      const all = (await seasonApplicants(season)).filter(a => a.decision !== 'withdrawn');
      const forms = await loadForms(db, { season });
      const names = await userNames(all.map(a => a.gradedBy));
      const pool = all.filter(a => a.grade || forms.has(a.id)).map(a => gradeRow(a, forms.get(a.id), cfg, names));
      // ההצעה שנשמרה בתיק מתעדכנת כאן אם התיישנה (טופס שנכנס בלי אירוע, למשל בייבוא)
      await refreshHints(db, { applicants: all, forms, cfg });
      const key = r => normName(r.yeshiva) || '-';
      const groups = new Map();
      for (const r of pool) {
        const g = groups.get(key(r)) ?? { key: key(r), names: new Map(), total: 0, graded: 0 };
        g.total += 1; if (r.grade) g.graded += 1;
        g.names.set(r.yeshiva || '', (g.names.get(r.yeshiva || '') ?? 0) + 1);
        groups.set(key(r), g);
      }
      const yeshivot = [...groups.values()].map(g => ({ key: g.key, name: [...g.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'he'))[0][0] || 'בלי ישיבה', total: g.total, graded: g.graded }))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'he'));
      const scoped = yeshiva ? pool.filter(r => key(r) === (normName(yeshiva) || '-')) : pool;
      const is = { ungraded: r => !r.grade && r.ready, partial: r => !r.grade && !r.ready, graded: r => !!r.grade, all: () => true };
      const counts = { total: scoped.length, graded: scoped.filter(is.graded).length, ungraded: scoped.filter(is.ungraded).length, partial: scoped.filter(is.partial).length };
      const rows = scoped.filter(is[filter]).sort((a, b) => key(a).localeCompare(key(b), 'he') || String(a.lastName).localeCompare(String(b.lastName), 'he') || String(a.firstName).localeCompare(String(b.firstName), 'he') || a.no - b.no);
      return { season, seasonTitle: seasonTitle(settings, season), filter, yeshiva: yeshiva || null, rows, counts, yeshivot, grades: GRADES, canManage: admCan(me, 'manage') };
    },

    /** השאלון וההמלצה של מועמד אחד, כפי שהמדרג צריך אותם: התשובות עצמן, בלי פרטי קשר ובלי תשובות רגישות */
    'GET /api/admissions/grade/forms': async ({ me, url }) => {
      needAdm(me, 'grade');
      const a = await live(idParam(url));
      const forms = (await loadForms(db, { ids: [a.id] })).get(a.id) ?? { questionnaires: [], recommendations: [] };
      const cfg = hintConfig(await admSettings(db));
      return { id: a.id,
        questionnaires: forms.questionnaires.map(f => ({ id: f.id, title: f.title, submittedAt: f.submittedAt, answers: contentAnswers(f.def, f.answers) })),
        recommendations: forms.recommendations.map(f => ({ id: f.id, title: f.title, submittedAt: f.submittedAt,
          by: { name: f.ident.recName ?? null, role: f.ident.recRole ?? null, yeshiva: f.ident.recYeshiva ?? null },
          ratings: ratingRows(f.def, f.answers, cfg).map(r => ({ l: r.label, v: r.value, p: r.pos, n: r.of, w: r.weight > 0 ? 1 : 0 })), answers: contentAnswers(f.def, f.answers) })) };
    },

    /** קביעת דרגה. grade: אחת מתשע הדרגות, או null למחיקה. note: הערה של המדרג (אפשר לשלוח רק אותה). */
    'POST /api/admissions/grade': async ({ me, body }) => {
      needAdm(me, 'grade');
      const id = bodyId(body);
      let grade;
      if (body.grade !== undefined) {
        if (body.grade !== null && !GRADES.includes(body.grade)) throw fail(400, 'דרגה לא מוכרת. הדרגות: א, ב, ג, עם פלוס, מינוס או בלי סימן, ו־ד.');
        grade = body.grade;
      }
      let note;
      if (body.note !== undefined) {
        if (body.note !== null && typeof body.note !== 'string') throw fail(400, 'הערה לא תקינה');
        note = String(body.note ?? '').trim().slice(0, 1000) || null;
      }
      if (grade === undefined && note === undefined) throw fail(400, 'לא נשלחה דרגה');
      return setGrade(me, id, { grade, note });
    },

    /** ההגדרות של ההצעה המחושבת, והשורות של טבלת ההערכות שבטופס ההמלצה (לקביעת המשקלים) */
    'GET /api/admissions/grade/settings': async ({ me }) => {
      needAdm(me, 'manage');
      const settings = await admSettings(db);
      const form = await ctx.forms?.byKind?.('recommendation');
      const grid = form?.published ? ratingGrid(form.published) : null;
      const yeshivot = (await db.query(`SELECT yeshiva, count(*)::int AS n FROM adm_applicants WHERE season = $1 AND merged_into IS NULL AND yeshiva IS NOT NULL AND yeshiva <> '' GROUP BY yeshiva ORDER BY n DESC, yeshiva LIMIT 80`, [settings.season])).rows
        .map(r => ({ name: r.yeshiva, n: r.n }));
      return { hint: hintConfig(settings), defaults: DEFAULT_HINT, flags: HINT_FLAGS, grades: GRADES,
        rows: (grid?.rows ?? []).map(r => ({ id: r.id, label: r.label })), scale: (grid?.scale ?? []).map(s => s.label), yeshivot };
    },
    'POST /api/admissions/grade/settings': async ({ me, body }) => {
      needAdm(me, 'manage');
      const reset = body?.reset === true;
      const patch = reset ? null : cleanHintConfig(body?.hint);
      const settings = await db.tx(async q => {
        const saved = (await q.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [SETTINGS_KEY])).rows[0]?.value ?? {};
        const before = saved[HINT_KEY] ?? null;
        const next = { ...saved };
        if (reset) delete next[HINT_KEY]; else next[HINT_KEY] = { ...(before ?? {}), ...patch };
        await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [SETTINGS_KEY, JSON.stringify(next)]);
        await admAudit(q, me, 'grade.settings', HINT_KEY, next[HINT_KEY] ?? null, before);
        return next;
      });
      const full = await admSettings(db);
      const changed = await refreshHints(db, { season: full.season, cfg: hintConfig(full) });
      return { hint: hintConfig(settings), changed };
    },

    // ================================================================= תמונה ותיק (לכל המסכים של החלק הזה)
    /** התמונה של מועמד. v בכתובת = מזהה הקובץ, כדי שהדפדפן ישמור אותה. */
    'GET /api/admissions/flow/photo': async ({ me, url }) => {
      needAdm(me, 'any');
      const a = await needApplicant(db, idParam(url));
      const f = a.photoFile ? await readFile(db, a.photoFile) : null;
      if (!f || !PHOTO_TYPES.has(f.mime)) throw fail(404, 'אין תמונה');
      return { raw: f.bytes, type: f.mime, cache: 'private, max-age=86400' };
    },

    /** מה שהחלק הזה מציג בתיק המועמד: דירוג והצעה, אסיפה וטופס היכרות, והקישור לתלמיד. מי שרשאי רק לדרג מקבל רק את הדירוג. */
    'GET /api/admissions/flow/card': async ({ me, url }) => {
      needAdm(me, 'any');
      const a = await needApplicant(db, idParam(url));
      const settings = await admSettings(db);
      const view = admCan(me, 'view');
      const forms = (await loadForms(db, { ids: [a.id] })).get(a.id);
      const names = await userNames([a.gradedBy, a.arrivedBy, a.assemblyBy, a.approvedBy, a.handedBy]);
      const row = gradeRow(a, forms, hintConfig(settings), names);
      const out = { id: a.id, no: Number(a.no), name: applicantName(a), can: { grade: admCan(me, 'grade'), view, manage: admCan(me, 'manage'), handover: admCan(me, 'manage') && can(me, 'students.create') },
        grade: { grade: a.grade, note: a.gradeNote, at: a.gradedAt, by: row.gradedBy, hint: row.hint, ratings: row.ratings, ready: row.ready, quests: row.quests, recs: row.recs } };
      if (!view) return out;
      const intro = a.introFile ? await readFile(db, a.introFile) : null;
      const student = a.studentId ? (await db.query('SELECT id, last_name, first_name, student_no, deleted_at FROM students WHERE id = $1', [a.studentId])).rows[0] : null;
      const check = placementCheck(a);
      out.assembly = { accepted: isAccepted(a), decision: a.decision, arrivedAt: a.arrivedAt, arrivedBy: byName(names, a.arrivedBy), assemblyAt: a.assemblyAt, assemblyBy: byName(names, a.assemblyBy),
        phone: a.phone, assemblyPhone: a.assemblyPhone, phoneDiffers: !!a.assemblyPhone && !!a.phone && !samePhone(a.phone, a.assemblyPhone),
        intro: intro ? { id: intro.id, filename: intro.filename, mime: intro.mime, size: intro.size, at: intro.createdAt } : null,
        approvedAt: a.approvedAt, approvedBy: byName(names, a.approvedBy), blockers: check.blockers, autoApprove: !!settings.autoApprove };
      out.handover = { studentId: a.studentId, student: student ? { id: student.id, name: `${student.last_name} ${student.first_name}`.trim(), studentNo: student.student_no, deleted: !!student.deleted_at } : null,
        handedAt: a.studentId ? a.handedAt : null, handedBy: a.studentId ? byName(names, a.handedBy) : null, mode: settings.handover, blocked: a.studentId ? null : a.details?.flow?.blocked ?? null,
        kvutzaYear: seasonYear(settings, a.season), introCopied: !!(a.introFile && a.details?.flow?.introDocs?.[a.introFile]) };
      return out;
    },

    // ================================================================= אסיפת ההיכרות
    /**
     * המתקבלים של המחזור, עם מי הגיע, מי השתתף ומי נסרק. all=1: גם מי שעוד לא התקבל (למי שמגיע לדלת ואינו ברשימה).
     * counters: מתוך המתקבלים. tray: סריקות שעוד לא שויכו למועמד.
     */
    'GET /api/admissions/assembly/list': async ({ me, url }) => {
      needAdm(me, 'manage');
      const { settings, season } = await seasonParam(url);
      const everyone = await seasonApplicants(season);
      const accepted = everyone.filter(isAccepted);
      const pool = url.searchParams.get('all') === '1' ? everyone.filter(a => isAccepted(a) || a.assemblyAt || !['withdrawn'].includes(a.decision)) : everyone.filter(a => isAccepted(a) || a.assemblyAt);
      const rows = pool.filter(searcher(url.searchParams.get('q') ?? '')).map(assemblyRow);
      const counters = { accepted: accepted.length, arrived: accepted.filter(a => a.arrivedAt).length, attended: accepted.filter(a => a.assemblyAt).length,
        scanned: accepted.filter(a => a.introFile).length, approved: accepted.filter(a => a.approvedAt).length,
        waiting: accepted.filter(a => !a.assemblyAt).length, blocked: accepted.filter(a => a.assemblyAt && !a.approvedAt).length, noScan: accepted.filter(a => a.assemblyAt && !a.introFile).length,
        others: everyone.filter(a => a.assemblyAt && !isAccepted(a)).length };
      return { season, seasonTitle: seasonTitle(settings, season), rows, counters, tray: await trayOf(), autoApprove: !!settings.autoApprove };
    },

    /**
     * סימון השתתפות באסיפה. phone: המספר שהתלמיד מסר (רשות). undo: true מבטל את הסימון.
     * נקבעות רק העובדות: הגיע (אם עוד לא סומן), השתתף, והטלפון. האישור לשיבוץ מחושב מהן.
     */
    'POST /api/admissions/assembly/checkin': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = bodyId(body);
      const before = await live(id);
      if (body.undo === true) {
        const undone = await db.tx(async q => {
          const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
          if (!row.assembly_at) return null;
          const a = applicantOut(row);
          const last = (await q.query(`SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'assembly' ORDER BY id DESC LIMIT 8`, [id])).rows.map(r => r.data ?? {}).find(d => d.first) ?? {};
          const phones = last.phoneAdded && a.assemblyPhone ? a.phones.filter(p => !samePhone(p, a.assemblyPhone)) : a.phones;
          const clearPhone = last.phoneFilled && samePhone(a.phone, a.assemblyPhone);
          await q.query(`UPDATE adm_applicants SET assembly_at = NULL, assembly_by = NULL, assembly_phone = NULL, arrived_at = $2, arrived_by = $3, phones = $4, phone = $5, updated_at = now() WHERE id = $1`,
            [id, last.arrivedSet ? null : row.arrived_at, last.arrivedSet ? null : row.arrived_by, phones, clearPhone ? null : row.phone]);
          await logEvent(q, id, 'assembly', { value: false }, { userId: me.id });
          if (last.arrivedSet) await logEvent(q, id, 'arrived', { value: false, via: 'assembly' }, { userId: me.id });
          return { arrivedCleared: !!last.arrivedSet };
        });
        const after = await recompute(db, id, { now, userId: me.id });
        if (undone) { await ctx.emit('assembly', id, { value: false }); if (undone.arrivedCleared) await ctx.emit('arrived', id, { value: false }); }
        const fresh = await needApplicant(db, id);
        return { ok: true, undone: !!undone, applicant: assemblyRow({ ...fresh, approvedAt: after?.approvedAt ?? fresh.approvedAt, stage: after?.stage ?? fresh.stage }) };
      }
      let phone = null;
      if (body.phone != null && String(body.phone).trim() !== '') {
        phone = normPhone(body.phone);
        if (!phone) throw fail(400, 'מספר הטלפון לא תקין. מספר מחוץ לארה״ב ולישראל כותבים עם קידומת המדינה.');
      }
      const done = await db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
        const a = applicantOut(row);
        const at = now();
        const first = !a.assemblyAt;
        const arrivedSet = !a.arrivedAt && body.arrived !== false;
        const phoneChanged = !!phone && !samePhone(phone, a.assemblyPhone);
        if (!first && !arrivedSet && !phoneChanged) return { changed: false };
        const phoneAdded = !!phone && !a.phones.some(p => samePhone(p, phone));
        const phoneFilled = !!phone && !a.phone;
        const phoneDiffers = !!phone && !!a.phone && !samePhone(phone, a.phone);
        await q.query(`UPDATE adm_applicants SET arrived_at = $2, arrived_by = $3, assembly_at = $4, assembly_by = $5, assembly_phone = $6, phones = $7, phone = $8, updated_at = now() WHERE id = $1`,
          [id, arrivedSet ? at : row.arrived_at, arrivedSet ? me.id : row.arrived_by, first ? at : row.assembly_at, first ? me.id : row.assembly_by, phone ?? row.assembly_phone,
            phoneAdded ? [...a.phones, phone] : a.phones, phoneFilled ? phone : row.phone]);
        if (arrivedSet) await logEvent(q, id, 'arrived', { via: 'assembly' }, { userId: me.id });
        await logEvent(q, id, 'assembly', { first, phone, phoneDiffers, phoneOnFile: phoneDiffers ? a.phone : undefined, arrivedSet, phoneAdded, phoneFilled }, { userId: me.id });
        return { changed: true, first, arrivedSet, phoneDiffers };
      });
      const after = await recompute(db, id, { now, userId: me.id });
      if (done.changed) {
        if (done.arrivedSet) await ctx.emit('arrived', id, { via: 'assembly' });
        await ctx.emit('assembly', id, { phone, first: done.first });
        if (!before.approvedAt && after?.approvedAt) await ctx.emit('placement.approved', id, { auto: after.approvedBy === 'auto' });
      }
      const fresh = await needApplicant(db, id);
      const row = assemblyRow(fresh);
      return { ok: true, unchanged: !done.changed, first: !!done.first, applicant: row, phoneDiffers: row.phoneDiffers, approved: !!fresh.approvedAt, blockers: placementCheck(fresh).blockers };
    },

    /**
     * העלאת טופסי היכרות סרוקים, אחד או רבים: files: [{ applicantId | null, filename, dataUrl }].
     * קובץ בלי מועמד משויך לבד לפי שם הקובץ (מספר הפנייה בתחילתו, או שם המועמד); מה שלא זוהה מחכה במגש "סריקות לא משויכות".
     */
    'POST /api/admissions/assembly/scans': async ({ me, body }) => {
      needAdm(me, 'manage');
      const files = Array.isArray(body?.files) ? body.files : null;
      if (!files?.length) throw fail(400, 'לא נשלחו קבצים');
      if (files.length > 40) throw fail(400, 'אפשר להעלות עד 40 קבצים בבת אחת');
      const settings = await admSettings(db);
      const season = typeof body.season === 'string' && SEASON.test(body.season) ? body.season : settings.season;
      let index = null;
      const results = [];
      for (const f of files) {
        const filename = String(f?.filename ?? '').slice(0, 200);
        try {
          const file = fileFromDataUrl(f?.dataUrl, { accept: 'any', maxBytes: FILE_LIMITS.intro });
          let target = null;
          let by = null;
          let miss = null;
          if (f?.applicantId != null && f.applicantId !== '') {
            target = await live(String(f.applicantId));
            by = 'given';
          } else {
            index ??= await seasonApplicants(season);
            const m = matchScanName(filename, index);
            if (m.applicant) { target = m.applicant; by = m.by; } else miss = m;
          }
          const saved = await db.tx(async q => {
            const s = await saveFile(q, { kind: 'intro', applicantId: null, filename: filename || `intro.${file.ext}`, mime: file.mime, bytes: file.bytes, createdBy: me.id });
            if (target) await attachIntro(q, me, target.id, s.id, { by, filename: s.filename });
            else await admAudit(q, me, 'intro.upload', s.id, { filename: s.filename, unassigned: true });
            return s;
          });
          if (target) await afterIntro(me, target.id, saved.id);
          results.push({ filename, ok: true, fileId: saved.id, mime: saved.mime, size: saved.size, applicantId: target?.id ?? null, name: target ? applicantName(target) : null, no: target ? Number(target.no) : null,
            matched: by, reason: miss?.reason ?? null, candidates: (miss?.candidates ?? []).map(c => ({ id: c.id, no: Number(c.no), name: applicantName(c) })) });
        } catch (error) {
          if (!error.status || error.status >= 500) throw error;
          results.push({ filename, ok: false, error: error.message });
        }
      }
      return { results, saved: results.filter(r => r.ok).length, matched: results.filter(r => r.applicantId).length, unassigned: results.filter(r => r.ok && !r.applicantId).length, tray: await trayOf() };
    },

    /** שיוך ידני של סריקה למועמד (או החזרה שלה למגש: applicantId: null) */
    'POST /api/admissions/assembly/assign': async ({ me, body }) => {
      needAdm(me, 'manage');
      const fileId = bodyId(body, 'fileId');
      const file = await readFile(db, fileId);
      if (!file || file.kind !== 'intro') throw fail(404, 'הסריקה לא נמצאה');
      const targetId = body.applicantId == null || body.applicantId === '' ? null : String(body.applicantId);
      const target = targetId ? await live(targetId) : null;
      const previous = file.applicantId && file.applicantId !== targetId ? file.applicantId : null;
      await db.tx(async q => {
        if (previous) {
          const cleared = (await q.query('UPDATE adm_applicants SET intro_file = NULL, updated_at = now() WHERE id = $1 AND intro_file = $2 RETURNING id', [previous, fileId])).rows.length;
          if (cleared) await logEvent(q, previous, 'intro.removed', { fileId, filename: file.filename, movedTo: targetId }, { userId: me.id });
        }
        if (target) await attachIntro(q, me, target.id, fileId, { by: 'manual', filename: file.filename });
        else await q.query('UPDATE adm_files SET applicant_id = NULL WHERE id = $1', [fileId]);
        await admAudit(q, me, 'intro.assign', fileId, { applicantId: targetId }, { applicantId: file.applicantId });
      });
      if (previous) { await recompute(db, previous, { now, userId: me.id }); await ctx.emit('intro.removed', previous, { fileId }); }
      if (target) await afterIntro(me, target.id, fileId);
      return { ok: true, fileId, applicantId: targetId, applicant: target ? assemblyRow(await needApplicant(db, target.id)) : null, tray: await trayOf() };
    },

    /** מחיקת סריקה שהועלתה בטעות. רק סריקה שעוד לא שויכה למועמד. */
    'POST /api/admissions/assembly/scan/remove': async ({ me, body }) => {
      needAdm(me, 'manage');
      const fileId = bodyId(body, 'fileId');
      const file = await readFile(db, fileId);
      if (!file || file.kind !== 'intro') throw fail(404, 'הסריקה לא נמצאה');
      if (file.applicantId) throw fail(409, 'הסריקה משויכת למועמד. קודם מחזירים אותה למגש.');
      await db.tx(async q => {
        await q.query(`DELETE FROM adm_files WHERE id = $1 AND kind = 'intro' AND applicant_id IS NULL`, [fileId]);
        await admAudit(q, me, 'intro.delete', fileId, null, { filename: file.filename, size: file.size });
      });
      return { ok: true, tray: await trayOf() };
    },

    /** הצגת טופס היכרות סרוק (גם מהמגש). הצפייה נרשמת ביומן. */
    'GET /api/admissions/assembly/scan': async ({ me, url }) => {
      needAdm(me, 'view');
      const file = await readFile(db, idParam(url));
      if (!file || file.kind !== 'intro') throw fail(404, 'הסריקה לא נמצאה');
      await admAudit(db, me, 'intro.view', file.id, { applicantId: file.applicantId });
      return fileResult(file, { download: url.searchParams.get('download') === '1' });
    },

    // ================================================================= העברה למסד התלמידים
    /**
     * פתיחת מועמדים שהתקבלו כתלמידים. ids (עד 500), groupId?, kvutzaYear?, status? (trial | active), enrolledOn?.
     * לכל מועמד: נבדק שאין תלמיד קיים שנראה אותו אדם; אם יש, חוזר duplicateOf ולא נפתח תלמיד, אלא אם נשלח force: true
     * (לפתוח בכל זאת) או linkTo: מזהה תלמיד (לקשר את התיק לתלמיד הקיים, למועמד אחד). מועמד שכבר תלמיד: לא קורה כלום.
     */
    'POST /api/admissions/handover': async ({ me, body }) => {
      needAdm(me, 'manage');
      if (!can(me, 'students.create')) throw fail(403, 'אין הרשאה להוסיף תלמידים');
      const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : body?.id ? [body.id] : []).map(x => String(x ?? '').trim()).filter(Boolean))];
      if (!ids.length) throw fail(400, 'לא נבחרו מועמדים');
      if (ids.length > 500) throw fail(400, 'אפשר להעביר עד 500 מועמדים בבת אחת');
      const settings = await admSettings(db);
      const status = body.status == null || body.status === '' ? 'trial' : body.status;
      if (!['trial', 'active'].includes(status)) throw fail(400, 'סטטוס לא מוכר (ניסיון או פעיל)');
      const enrolledOn = body.enrolledOn == null || body.enrolledOn === '' ? localDate(now()) : String(body.enrolledOn);
      if (!validDate(enrolledOn)) throw fail(400, 'תאריך הכניסה לא תקין');
      let groupId = null;
      if (body.groupId != null && body.groupId !== '') {
        groupId = String(body.groupId);
        if (!(await db.query('SELECT 1 FROM registration_groups WHERE id = $1', [groupId])).rows.length) throw fail(400, 'קבוצת הרישום לא נמצאה');
      }
      if (body.kvutzaYear != null && body.kvutzaYear !== '' && !KVUTZA_YEARS.includes(body.kvutzaYear)) throw fail(400, 'שנת קבוצה לא מוכרת');
      const linkTo = body.linkTo != null && body.linkTo !== '' ? String(body.linkTo) : null;
      if (linkTo && ids.length !== 1) throw fail(400, 'קישור לתלמיד קיים נעשה למועמד אחד בכל פעם');
      const students = await loadStudents(me);
      const results = [];
      for (const id of ids) {
        const season = (await db.query('SELECT season FROM adm_applicants WHERE id = $1', [id])).rows[0]?.season;
        const opts = { groupId, kvutzaYear: body.kvutzaYear || seasonYear(settings, season), status, enrolledOn };
        results.push(await handOne(me, id, opts, { force: body.force === true, linkTo, students }));
      }
      return { results, created: results.filter(r => r.ok && !r.already && !r.linked).length, linked: results.filter(r => r.linked).length,
        already: results.filter(r => r.already).length, duplicates: results.filter(r => r.duplicateOf).length, failed: results.filter(r => !r.ok && !r.duplicateOf).length };
    },

    /** תיק הקבלה של תלמיד (לכרטיס התלמיד): מאיזה תיק הוא נפתח, ומה היה בו בקצרה. applicant: null כשאין לו תיק קבלה. */
    'GET /api/admissions/by-student': async ({ me, url }) => {
      needAdm(me, 'view');
      const id = idParam(url);
      if (!(await studentInScope(me, id))) throw fail(404, 'התלמיד לא נמצא');   // also outside the user's groups: no probing of student ids
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE student_id = $1 AND merged_into IS NULL ORDER BY handed_at DESC NULLS LAST, no DESC LIMIT 1', [id])).rows[0]);
      if (!a) return { applicant: null };
      const settings = await admSettings(db);
      const n = (await db.query(`SELECT f.kind, count(*)::int AS n FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = $1 AND s.status = 'submitted' GROUP BY f.kind`, [a.id])).rows;
      const count = kind => n.find(r => r.kind === kind)?.n ?? 0;
      return { applicant: { id: a.id, no: Number(a.no), season: a.season, seasonTitle: seasonTitle(settings, a.season), stage: a.stage, decision: a.decision, decidedAt: a.decidedAt,
        grade: a.grade, yeshiva: a.yeshiva, arrivedAt: a.arrivedAt, assemblyAt: a.assemblyAt, approvedAt: a.approvedAt, handedAt: a.handedAt, hasIntro: !!a.introFile,
        questionnaires: count('applicant'), recommendations: count('recommendation'), openConditions: (a.conditions ?? []).filter(c => c.status === 'open').length } };
    },
  };

  return {
    routes,
    /** ההצעה מחושבת מחדש כשנכנס טופס לתיק; ההעברה האוטומטית למסד התלמידים נבדקת אחרי כל אירוע שיכול לפתוח אותה */
    async onEvent(kind, applicantId) {
      if (!applicantId) return;
      if (kind === 'submission.received') await refreshHints(db, { ids: [applicantId] });
      if (kind !== 'handover' && !kind.startsWith('message.')) await autoHandover(kind, applicantId);
    },
    /** לשימוש חלקים אחרים: הצעת הדרגה של מועמד, עם ההסבר */
    async hintFor(applicantId) {
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [applicantId])).rows[0]);
      if (!a) return null;
      return hintOf(a, (await loadForms(db, { ids: [a.id] })).get(a.id), hintConfig(await admSettings(db)));
    },
    refreshHints: options => refreshHints(db, options),
    /** העברה למסד התלמידים מחלק אחר (אותן בדיקות כמו בנתיב) */
    handover: (me, id, opts = {}, flags = {}) => handOne(me, id, { groupId: null, kvutzaYear: null, status: 'trial', enrolledOn: localDate(now()), ...opts }, flags),
  };
}

// ===================================================================================================================
// נתוני הדגמה (נקרא מ־src/adm-seed.mjs אחרי הזריעה הבסיסית). לא משנה שלב של אף מועמד.
// ===================================================================================================================
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  let c = 0xFFFFFFFF;
  for (const b of body) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; }
  const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ 0xFFFFFFFF) >>> 0);
  return Buffer.concat([len, body, crc]);
}
/** "דף סרוק" קטן להדגמה ולבדיקות: PNG אפור עם שורות, כמו טופס שמולא ביד */
export function demoScan(seed = 0) {
  const w = 150, h = 200;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) {
      let v = 246;
      if (y > 12 && y < 26 && x > 30 && x < 120) v = 70;                                             // כותרת
      else if (y > 40 && (y - 40) % 14 === 0 && x > 12 && x < 138) v = 190;                           // שורות
      else if (y > 40 && (y - 40) % 14 > 5 && (y - 40) % 14 < 10 && x > 138 - ((y * 7 + seed * 13) % 90) - 20 && x < 136 && (x + y + seed) % 5 < 3) v = 95;   // "כתב יד"
      raw[y * (w + 1) + 1 + x] = v;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
/** PDF זעיר ותקין של עמוד אחד, להדגמה ולבדיקות */
export function demoPdf(text = 'Introduction form (demo)') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 18 Tf 60 520 Td (${String(text).replace(/[()\\]/g, ' ')}) Tj ET\n0.6 w 60 480 m 360 480 l S 60 450 m 360 450 l S 60 420 m 360 420 l S`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * תוספת להדגמה: הצעת דרגה אמיתית (מחושבת מההמלצות שנזרעו) לכל המועמדים, מספר טלפון שונה שנמסר באסיפה אצל משתתף אחד,
 * ושלוש סריקות שעוד לא שויכו למועמד. לא זורק שגיאה.
 */
export async function seedDemo(db, cipher, { applicants = [], season = null } = {}) {
  try {
    const seasons = season ? [season] : [...new Set(applicants.map(a => a.season))];
    for (const s of seasons) await refreshHints(db, { season: s });
  } catch (error) { console.error('admissions flow seed: hints', error.message); }
  try {
    const attended = applicants.filter(a => a.assemblyAt && a.phone && !a.studentId).sort((x, y) => x.no - y.no)[0];
    if (attended) {
      const other = `+1929555${String(7000 + (Number(attended.no) % 1000)).padStart(4, '0')}`;
      await db.query('UPDATE adm_applicants SET assembly_phone = $2::text, phones = array_append(phones, $2::text) WHERE id = $1 AND NOT ($2::text = ANY(phones))', [attended.id, other]);
    }
  } catch (error) { console.error('admissions flow seed: assembly phone', error.message); }
  try {
    const have = (await db.query(`SELECT count(*)::int AS n FROM adm_files WHERE kind = 'intro' AND applicant_id IS NULL`)).rows[0].n;
    if (!have) {
      const who = applicants.find(a => ['accepted', 'conditional'].includes(a.decision) && a.assemblyAt && !a.introFile);
      const files = [
        ['סריקה 0007.pdf', 'application/pdf', demoPdf('Introduction form, scan 0007 (demo)')],
        ['IMG_2231.png', 'image/png', demoScan(1)],
        [who ? `טופס היכרות ${who.lastName}.png` : 'טופס היכרות.png', 'image/png', demoScan(2)],
      ];
      for (const [filename, mime, bytes] of files) await saveFile(db, { kind: 'intro', applicantId: null, filename, mime, bytes, createdBy: null });
    }
  } catch (error) { console.error('admissions flow seed: scans', error.message); }
}
