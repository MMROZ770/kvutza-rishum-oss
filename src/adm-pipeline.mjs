// קבלת תלמידים: מעקב המועמדים ותיק המועמד (צד השרת). החוזה: r12-adm-spec.md, חלק C.
//   GET  /api/admissions/list        הרשימה: חיפוש, סינון, תורי החריגים עם המונים שלהם, וסיכום לפי שלב
//   GET  /api/admissions/applicant   תיק מועמד אחד (מי שרשאי רק לדרג מקבל רק את מה שנדרש לדירוג)
//   POST /api/admissions/applicant/save · decision · stage · condition · condition/remove · request · request/done ·
//        milestone · assign · tags · track · note · delete
//   GET  /api/admissions/rules · POST /api/admissions/rules · rules/preview · rules/apply   "החלטה מוצעת לפי הדרגה"
//   GET  /api/admissions/stats · GET /api/admissions/export
// כל פעולה על כמה מועמדים מקבלת ids (עד 500), עונה לכל מועמד בנפרד, מחשבת מחדש את התיק (recompute) ומודיעה לשאר החלקים (ctx.emit).
import { newId } from './security.mjs';
import { getSetting, audit } from './store.mjs';
import { validEmail, formatPhone } from './phones.mjs';
import { fail, needAdm, admCan, admSettings, normEmail, normPhone, phoneTail, normName, applicantOut, columnOf, logEvent, createApplicant, recompute, admAudit, applicantFacts } from './adm-core.mjs';
import { GRADES, STAGES, STAGE_KEYS, DECISIONS, TRACKS, CONDITION_KINDS, MISSING, placementCheck, openConditions, blockingConditions, openRequests, applicantName,
  stageLabel, decisionLabel, trackLabel, missingLabel, gradeRank } from '../public/adm-shared.mjs';
import { matchName } from '../public/name-match.mjs';
import { hebrewDate } from '../public/hebrew.mjs';

const DAY = 86_400_000;
const MAX_IDS = 500;
const RULES_KEY = 'admissions_decision_rules';
const DECISION_KEYS = DECISIONS.map(d => d.key);
const TRACK_KEYS = TRACKS.map(t => t.key);
const KIND_KEYS = CONDITION_KINDS.map(k => k.key);
const ACCEPTED = ['accepted', 'conditional'];
const isAccepted = a => ACCEPTED.includes(a.decision);
const isOut = a => ['rejected', 'withdrawn'].includes(a.decision);
const iso = v => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const localDay = v => (v ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(v)) : null);
const hebDay = v => (v ? hebrewDate(localDay(v)) : '');
const DEFAULT_TEXT = { terms: 'חתימה על התנאים המיוחדים', deposit: 'משכון', other: '' };

// ===== חתימה על התנאים באתר (האזור האישי של המועמד, src/adm-public.mjs) =====
// signer: מי חותם (parent ברירת המחדל: השנה התנאים נועדו להורים; student: נוסח שמופנה לתלמיד) · terms: הנוסח המלא לחתימה, כמו שנכתב
// אחרי החתימה: signed { at, name, role, contact, ip, hash } ו־termsSnapshot (הנוסח המדויק שנחתם; עריכה של התנאי אחר כך לא משנה אותו)
const SIGNERS = ['parent', 'student'];
export const TERMS_MAX = 6000;
/** האם חותמים על התנאי באתר: "תנאים" (או "תנאי אחר" שהמנהל סימן לחתימה), עם נוסח לחתימה. משכון לעולם לא נחתם באתר: הצוות מסמן שניתן. */
export const signableOnline = c => !!c && c.kind !== 'deposit' && (c.kind === 'terms' || c.signable === true) && !!String(c.terms ?? '').trim();
function cleanTerms(v) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string') throw fail(400, 'נוסח התנאים לא תקין');
  const s = v.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').trim();
  if (s.length > TERMS_MAX) throw fail(400, `נוסח התנאים ארוך מדי (עד ${TERMS_MAX} תווים, נכתבו ${s.length})`);
  return s;
}
function cleanSigner(v) {
  if (!SIGNERS.includes(v)) throw fail(400, 'מי חותם על התנאים: הורה או תלמיד');
  return v;
}
// ===== משכון: הסכום והמטבע (₪ או $). המשכון לא נחתם באתר: הצוות מסמן שניתן, והתאריך נשמר ב־doneAt. =====
export const CURRENCIES = { ILS: '₪', USD: '$' };
const AMOUNT_MAX = 1_000_000;
/** סכום חיובי (מספר, או מחרוזת כמו "5,000"), עד שתי ספרות אחרי הנקודה. ריק: null (בלי סכום). אחרת: שגיאה 400. */
function cleanAmount(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d[\d,]*(\.\d{1,2})?\s*$/.test(v) ? Number(v.replace(/[,\s]/g, '')) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > AMOUNT_MAX || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) throw fail(400, `סכום המשכון לא תקין: מספר חיובי עד ${AMOUNT_MAX.toLocaleString('en-US')}, עד שתי ספרות אחרי הנקודה`);
  return n;
}
function cleanCurrency(v) {
  if (v == null || v === '') return 'ILS';
  if (!CURRENCIES[v]) throw fail(400, 'המטבע של המשכון: ₪ או $');
  return v;
}
/** "₪5,000" */
export const moneyText = (amount, currency) => (amount == null ? '' : `${CURRENCIES[currency] ?? '₪'}${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);

// ===== ישיבה: אותו מפתח לכתיבים שונים של אותה ישיבה (לסינון ולקיבוץ) =====
const YESHIVA_ALIAS = { 'כפח': 'כפר חבד', 'קג': 'קרית גת' };
export function yeshivaKey(text) {
  let s = normName(text).replace(/קריית/g, 'קרית');
  for (let i = 0; i < 3; i++) s = s.replace(/^(ישיבת|ישיבה גדולה|ישיבה|תומכי תמימים|תותל|תות ל|ליובאוויטש)\s+/, '');
  return YESHIVA_ALIAS[s] ?? s;
}

// ===== תורי החריגים: טבלה אחת, שממנה נגזרים הסינון, המונים והצבע לפי גיל =====
// test(a, x, s): האם המועמד בתור (a: מועמד, x: { nq, nr, firstQ }, s: ההגדרות) · since: ממתי הוא שם · warn / late: אחרי כמה ימים התור נצבע
const QUEUES = [
  { key: 'waiting', label: 'ממתינים לתשובה שלנו', hint: 'כתבו לנו ועוד לא ענינו. מי שמחכה הכי הרבה זמן: ראשון.',
    test: a => !!a.waitingSince, since: a => a.waitingSince, warn: s => Math.min(1, s.slaDays / 2), late: s => s.slaDays },
  { key: 'no-recommendation', label: 'חסרה המלצה', hint: 'מילאו שאלון, עבר הזמן שנקבע בהגדרות, ועוד לא התקבלה המלצה.',
    test: (a, x, s, now) => x.nq > 0 && x.nr === 0 && !a.decision && x.firstQ && now - new Date(x.firstQ).getTime() >= s.recommendationDays * DAY,
    since: (a, x) => x.firstQ, warn: s => s.recommendationDays, late: s => s.recommendationDays * 2 },
  { key: 'no-questionnaire', label: 'בלי שאלון', hint: 'התיק נפתח מהמלצה או מהמשרד הגשמי, והמועמד עוד לא מילא שאלון.',
    test: (a, x) => x.nq === 0 && !isOut(a), since: a => a.createdAt, warn: () => 3, late: () => 7 },
  { key: 'unverified', label: 'פרטי קשר לא מאומתים', hint: 'מילאו שאלון, ואין טלפון או מייל שאומתו בקוד.',
    test: a => a.missing.includes('contact') && !isOut(a) },
  { key: 'requests', label: 'ביקשנו השלמה', hint: 'ביקשנו מהמועמד להשלים משהו, ועוד לא קיבלנו.',
    test: a => openRequests(a).length > 0 && !isOut(a), since: a => openRequests(a).map(r => r.at).filter(Boolean).sort()[0] ?? null, warn: () => 3, late: () => 7 },
  { key: 'to-grade', label: 'ממתינים לדירוג', hint: 'השאלון וההמלצה התקבלו, ועוד לא נקבעה דרגה.', test: a => a.stage === 'ready' },
  { key: 'to-decide', label: 'דורגו, ממתינים להחלטה', hint: 'נקבעה דרגה ועוד לא התקבלה החלטה. כאן נמצאת "החלטה לפי הדרגה".',
    test: a => a.stage === 'graded', since: a => a.gradedAt, warn: () => 2, late: () => 5 },
  { key: 'conditions', label: 'התקבלו, ויש תנאי פתוח', hint: 'התקבלו בתנאי, והתנאי (חתימה על תנאים, משכון) עוד לא מולא.',
    test: a => isAccepted(a) && openConditions(a).length > 0, since: a => a.decidedAt, warn: () => 7, late: () => 14 },
  { key: 'office-pending', label: 'לסמן במשרד הגשמי', hint: 'התקבלו, במסלול המשרד הגשמי, ועוד לא סומנו Accepted במשרד.',
    test: a => isAccepted(a) && ['office', 'both'].includes(a.track) && !a.officeAcceptedAt, since: a => a.decidedAt, warn: () => 2, late: () => 5 },
  { key: 'union-pending', label: 'לדווח לאיגוד', hint: 'התקבלו, במסלול איגוד תלמידי הקבוצה, ועוד לא דווחו לאיגוד.',
    test: a => isAccepted(a) && ['union', 'both'].includes(a.track) && !a.unionReportedAt, since: a => a.decidedAt, warn: () => 2, late: () => 5 },
  { key: 'no-track', label: 'התקבלו, בלי מסלול לינה', hint: 'התקבלו, ועוד לא ידוע אם הלינה דרך המשרד הגשמי או דרך האיגוד.',
    test: a => isAccepted(a) && !a.track, since: a => a.decidedAt, warn: () => 3, late: () => 7 },
  { key: 'arrived-no-assembly', label: 'הגיעו, ועוד לא היו באסיפה', hint: 'סומנו שהגיעו, ועוד לא השתתפו באסיפת ההיכרות.',
    test: a => isAccepted(a) && !!a.arrivedAt && !a.assemblyAt, since: a => a.arrivedAt, warn: () => 2, late: () => 5 },
  { key: 'blocked', label: 'היו באסיפה, ולא מאושרים לשיבוץ', hint: 'השתתפו באסיפת ההיכרות, ומשהו מעכב את האישור לשיבוץ (תנאי פתוח או עצירה ידנית).',
    test: a => isAccepted(a) && !!a.assemblyAt && !a.approvedAt, since: a => a.assemblyAt, warn: () => 2, late: () => 5 },
  { key: 'approved-no-student', label: 'מאושרים, ועוד לא תלמידים', hint: 'מאושרים לשיבוץ, ועוד לא נפתחו במסד התלמידים.',
    test: a => isAccepted(a) && !!a.approvedAt && !a.studentId, since: a => a.approvedAt, warn: () => 1, late: () => 3 },
];
const QUEUE = Object.fromEntries(QUEUES.map(q => [q.key, q]));
const toneOf = (queue, since, settings, now) => {
  if (!queue.warn || !since) return null;
  const days = (now - new Date(since).getTime()) / DAY;
  return days >= queue.late(settings) ? 'late' : days >= queue.warn(settings) ? 'warn' : 'fresh';
};

// ===== "החלטה מוצעת לפי הדרגה" =====
// השנה ההחלטה הלכה אחרי הדרגה כמעט בלי יוצא מן הכלל. הכלל רק מציע: אדם מאשר כל החלטה. שום כלל אינו דוחה מועמד.
export const DEFAULT_RULES = Object.fromEntries(GRADES.map(g => [g,
  g === 'ד' ? { decision: 'none' }                                     // ד: בלי הצעה, המנהל מחליט בעצמו על כל מועמד
    : g === 'ב-' ?{ decision: 'conditional', condition: { kind: 'terms', text: DEFAULT_TEXT.terms, blocks: true } }
    : g.startsWith('ג') ? { decision: 'conditional', condition: { kind: 'deposit', text: DEFAULT_TEXT.deposit, blocks: true } }
      : { decision: 'accepted' }]));
function cleanRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'לא נשלחו כללים');
  const out = {};
  for (const g of GRADES) {
    const r = input[g] ?? DEFAULT_RULES[g];
    if (!r || !['accepted', 'conditional', 'none'].includes(r.decision)) throw fail(400, `הכלל של הדרגה ${g} לא תקין`);
    out[g] = { decision: r.decision };
    if (r.decision === 'conditional') {
      const kind = KIND_KEYS.includes(r.condition?.kind) ? r.condition.kind : 'terms';
      out[g].condition = { kind, text: String(r.condition?.text ?? '').trim().slice(0, 300) || DEFAULT_TEXT[kind] || 'תנאי', blocks: r.condition?.blocks !== false };
    }
  }
  return out;
}
/** ההחלטה שהכללים מציעים למועמד לפי הדרגה שלו, או null (אין דרגה, או שהכלל של הדרגה הוא "בלי הצעה") */
function suggestionFor(rules, a) {
  const r = a?.grade ? rules[a.grade] : null;
  if (!r || r.decision === 'none') return null;
  return { grade: a.grade, decision: r.decision, condition: r.decision === 'conditional' ? r.condition : null };
}

// ===== שדות שאפשר לערוך ידנית =====
const FIELDS = {
  firstName: ['שם פרטי', 'name'], lastName: ['שם משפחה', 'name'], nickname: ['כינוי', 'text', 60], birthDate: ['תאריך לידה', 'date'],
  phone: ['טלפון', 'phone'], email: ['מייל', 'email'], fatherName: ['שם האב', 'text', 80], motherName: ['שם האם', 'text', 80],
  fatherPhone: ['טלפון האב', 'phone'], motherPhone: ['טלפון האם', 'phone'], fatherEmail: ['מייל האב', 'email'], motherEmail: ['מייל האם', 'email'],
  city: ['עיר', 'text', 80], country: ['מדינה', 'text', 60], yeshiva: ['ישיבה', 'text', 120], yeshivaId: ['ישיבה (מהרשימה)', 'text', 40],
  track: ['מסלול', 'track'], assignedTo: ['אחראי', 'user'], tags: ['תגיות', 'tags'], note: ['הערה', 'text', 4000],
  phones: ['טלפונים נוספים', 'phones'], emails: ['מיילים נוספים', 'emails'],
};
const str = (v, max) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const cleanTag = v => str(v, 30).replace(/[,\n]/g, ' ').replace(/\s+/g, ' ').trim();
function cleanTags(list, label = 'תגיות') {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail(400, `${label}: צריך רשימה`);
  return [...new Set(list.map(cleanTag).filter(Boolean))].slice(0, 20);
}
function cleanField(key, value, staffIds) {
  const [label, kind, max] = FIELDS[key];
  const empty = value == null || value === '';
  switch (kind) {
    case 'name': return str(value, 80).replace(/\s+/g, ' ');
    case 'text': return empty ? null : str(value, max) || null;
    case 'date': {
      if (empty) return null;
      const s = String(value);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`)) || new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) !== s) throw fail(400, `${label}: תאריך לא תקין`);
      const year = Number(s.slice(0, 4)); const now = new Date().getUTCFullYear();
      if (year < now - 60 || year > now - 10) throw fail(400, `${label}: השנה לא נראית נכונה`);
      return s;
    }
    case 'phone': { if (empty) return null; const p = normPhone(value); if (!p) throw fail(400, `${label}: מספר לא תקין. מספר מחוץ לארה״ב ולישראל כותבים עם קידומת המדינה (‎+44…)`); return p; }
    case 'email': { if (empty) return null; const e = normEmail(value); if (!validEmail(e)) throw fail(400, `${label}: כתובת לא תקינה`); return e; }
    case 'phones': { if (empty) return []; if (!Array.isArray(value)) throw fail(400, `${label}: צריך רשימה`); return [...new Set(value.filter(v => v != null && v !== '').map(v => { const p = normPhone(v); if (!p) throw fail(400, `${label}: המספר ${str(v, 30)} לא תקין`); return p; }))].slice(0, 20); }
    case 'emails': { if (empty) return []; if (!Array.isArray(value)) throw fail(400, `${label}: צריך רשימה`); return [...new Set(value.filter(v => v != null && v !== '').map(v => { const e = normEmail(v); if (!validEmail(e)) throw fail(400, `${label}: הכתובת ${str(v, 60)} לא תקינה`); return e; }))].slice(0, 20); }
    case 'track': if (empty) return null; if (!TRACK_KEYS.includes(value)) throw fail(400, 'מסלול לא מוכר'); return value;
    case 'user': if (empty) return null; if (!staffIds.has(String(value))) throw fail(400, 'האחראי שנבחר אינו בצוות קבלת התלמידים'); return String(value);
    case 'tags': return cleanTags(value, label);
    default: return null;
  }
}
const showValue = (key, v) => (v == null || v === '' ? '' : Array.isArray(v) ? v.map(x => (FIELDS[key][1] === 'phones' ? formatPhone(x) : x)).join(', ') : FIELDS[key][1] === 'phone' ? formatPhone(v) : key === 'track' ? trackLabel(v) : String(v));

export function admPipeline(ctx) {
  const { db } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());

  // ===== הצוות (לבחירת אחראי ולהצגת שמות) =====
  async function staffList() {
    const rows = (await db.query(`SELECT u.id, u.display_name, u.role, o.permission, o.granted FROM users u
      LEFT JOIN user_permission_overrides o ON o.user_id = u.id AND o.permission LIKE 'admissions.%'
      WHERE u.is_active AND u.deleted_at IS NULL ORDER BY u.display_name`)).rows;
    const users = new Map();
    for (const r of rows) {
      if (!users.has(r.id)) users.set(r.id, { id: r.id, name: r.display_name, role: r.role, overrides: new Map() });
      if (r.permission) users.get(r.id).overrides.set(r.permission, r.granted);
    }
    return [...users.values()].filter(u => admCan(u, 'view')).map(u => ({ id: u.id, name: u.name }));
  }
  const rulesNow = async () => { const saved = await getSetting(db, RULES_KEY, null); try { return saved ? cleanRules(saved) : DEFAULT_RULES; } catch { return DEFAULT_RULES; } };

  // ===== טעינת כל המועמדים של מחזור, עם מספר הטפסים של כל אחד =====
  async function loadSeason(season) {
    const rows = (await db.query(`SELECT a.*, COALESCE(x.nq, 0) AS nq, COALESCE(x.nr, 0) AS nr, x.first_q
      FROM adm_applicants a LEFT JOIN (
        SELECT s.applicant_id, (count(*) FILTER (WHERE f.kind = 'applicant'))::int AS nq, (count(*) FILTER (WHERE f.kind = 'recommendation'))::int AS nr,
          min(s.submitted_at) FILTER (WHERE f.kind = 'applicant') AS first_q
        FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.status = 'submitted' AND s.applicant_id IS NOT NULL GROUP BY s.applicant_id
      ) x ON x.applicant_id = a.id
      WHERE a.season = $1 AND a.merged_into IS NULL`, [season])).rows;
    return rows.map(r => ({ a: applicantOut(r), x: { nq: Number(r.nq), nr: Number(r.nr), firstQ: r.first_q ?? null } }));
  }
  /** השורה של מועמד ברשימה */
  function summary({ a, x }) {
    return { id: a.id, no: a.no, season: a.season, firstName: a.firstName, lastName: a.lastName, nickname: a.nickname, name: applicantName(a),
      yeshiva: a.yeshiva, yeshivaKey: yeshivaKey(a.yeshiva), city: a.city, phone: a.phone, stage: a.stage, stageManual: !!a.stageManual, grade: a.grade, gradeHint: a.gradeHint,
      decision: a.decision, decidedAt: iso(a.decidedAt), track: a.track, missing: a.missing, waitingSince: iso(a.waitingSince),
      conditions: (a.conditions ?? []).map(c => ({ id: c.id, kind: c.kind, text: c.text, blocks: c.blocks, status: c.status })),
      openConditions: openConditions(a).length, blockingConditions: blockingConditions(a).length, openRequests: openRequests(a).length,
      assignedTo: a.assignedTo, studentId: a.studentId, hasPhoto: !!a.photoFile, photoFile: a.photoFile, tags: a.tags, hold: !!a.hold,
      arrivedAt: iso(a.arrivedAt), assemblyAt: iso(a.assemblyAt), approvedAt: iso(a.approvedAt), officeAcceptedAt: iso(a.officeAcceptedAt), unionReportedAt: iso(a.unionReportedAt),
      counts: { questionnaires: x.nq, recommendations: x.nr }, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt) };
  }

  // ===== חיפוש: שם (גם בכתיב אחר, כינוי, סדר הפוך), טלפון (גם סוף המספר), מייל, מספר פנייה, ישיבה =====
  function search(all, text) {
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    const hits = new Map();          // id → ציון
    const put = (id, score) => { if ((hits.get(id) ?? 0) < score) hits.set(id, score); };
    if (digits.length >= 3 && !/[a-zא-ת@]/i.test(raw)) {
      const tail = digits.replace(/^0+/, '');
      for (const { a } of all) {
        if (String(a.no) === digits) { put(a.id, 3); continue; }
        const phones = [a.phone, a.fatherPhone, a.motherPhone, a.assemblyPhone, ...(a.phones ?? [])].filter(Boolean).map(p => p.replace(/\D/g, ''));
        if (phones.some(p => p.endsWith(tail) || (tail.length >= 9 && phoneTail(p) === phoneTail(tail)))) put(a.id, 2);
        else if (tail.length >= 4 && phones.some(p => p.includes(tail))) put(a.id, 1.5);
        else if (String(a.no).startsWith(digits)) put(a.id, 1.2);
      }
      return hits;
    }
    if (raw.includes('@')) {
      const needle = raw.toLowerCase();
      for (const { a } of all) if ([a.email, a.fatherEmail, a.motherEmail, ...(a.emails ?? [])].some(e => e && e.toLowerCase().includes(needle))) put(a.id, 2);
      return hits;
    }
    const tokens = normName(raw).split(' ').filter(Boolean);
    const ykey = yeshivaKey(raw);
    for (const { a } of all) {
      const hay = normName([a.lastName, a.firstName, a.nickname, a.yeshiva, a.city, a.fatherName, ...(a.tags ?? []), ...(a.emails ?? [])].filter(Boolean).join(' '));
      if (tokens.every(t => hay.includes(t))) put(a.id, 2);
      else if (ykey && ykey.length >= 2 && yeshivaKey(a.yeshiva) === ykey) put(a.id, 1.6);
    }
    // שמות קרובים: שגיאת הקלדה, כינוי, כתיב מלא או חסר, תעתיק לאנגלית
    const people = all.map(({ a }) => ({ id: a.id, last_name: a.lastName, first_name: a.firstName, nickname: a.nickname, father_name: a.fatherName }));
    for (const m of matchName(raw, people, { limit: 60, min: 0.58 })) put(m.studentId, Math.min(1.5, m.score));
    return hits;
  }

  // ===== סינון =====
  function parseFilter(url, settings) {
    const p = url?.searchParams ?? new URLSearchParams();
    const list = (name, allowed, what, fix = v => v) => {
      const raw = p.get(name);
      if (!raw) return null;
      const vals = raw.split(',').map(fix).map(s => s.trim()).filter(Boolean);
      for (const v of vals) if (!allowed.includes(v)) throw fail(400, `${what} לא מוכר`);
      return vals.length ? [...new Set(vals)] : null;
    };
    const season = p.get('season') || settings.season;
    if (!/^[\w-]{1,12}$/.test(season)) throw fail(400, 'מחזור לא תקין');
    const queue = p.get('queue') || null;
    if (queue && !QUEUE[queue]) throw fail(400, 'תור לא מוכר');
    const int = (name, fallback, min, max) => {
      const raw = p.get(name);
      if (raw == null || raw === '') return fallback;
      if (!/^\d{1,6}$/.test(raw)) throw fail(400, 'מספר העמוד לא תקין');
      return Math.min(max, Math.max(min, Number(raw)));
    };
    const short = name => { const v = (p.get(name) ?? '').trim(); if (v.length > 120) throw fail(400, 'ערך ארוך מדי בסינון'); return v || null; };
    return { season, queue,
      stage: list('stage', STAGE_KEYS, 'שלב'),
      grade: list('grade', [...GRADES, 'none'], 'דרגה', v => v.replace(/ $/, '+')),       // "+" בלי קידוד מגיע כרווח
      track: list('track', [...TRACK_KEYS, 'unset'], 'מסלול'),
      missing: list('missing', MISSING.map(m => m.key), 'סוג החוסר'),
      decision: list('decision', [...DECISION_KEYS, 'none'], 'החלטה'),
      assigned: short('assigned'), tag: short('tag'), yeshiva: short('yeshiva'), q: (p.get('q') ?? '').trim().slice(0, 100), sort: short('sort'),
      page: int('page', 1, 1, 100000), size: int('size', 500, 1, 1000) };
  }
  function applyFilter(all, f, { settings, me, at }) {
    const hits = search(all, f.q);
    const queue = f.queue ? QUEUE[f.queue] : null;
    const ykey = f.yeshiva ? yeshivaKey(f.yeshiva) : null;
    const assigned = f.assigned === 'me' ? me?.id : f.assigned;
    const rows = all.filter(({ a, x }) => {
      if (hits && !hits.has(a.id)) return false;
      if (queue && !queue.test(a, x, settings, at)) return false;
      if (f.stage && !f.stage.includes(a.stage)) return false;
      if (f.grade && !f.grade.includes(a.grade ?? 'none')) return false;
      if (f.track && !f.track.includes(a.track ?? 'unset')) return false;
      if (f.decision && !f.decision.includes(a.decision ?? 'none')) return false;
      if (f.missing && !f.missing.some(m => a.missing.includes(m))) return false;
      if (assigned && (assigned === 'none' ? !!a.assignedTo : a.assignedTo !== assigned)) return false;
      if (f.tag && !(a.tags ?? []).includes(f.tag)) return false;
      if (ykey != null && yeshivaKey(a.yeshiva) !== ykey) return false;
      return true;
    });
    const byName = (p, r) => applicantName(p.a).localeCompare(applicantName(r.a), 'he') || p.a.no - r.a.no;
    const time = v => (v ? new Date(v).getTime() : null);
    const nullsLast = (get, dir = 1) => (p, r) => { const u = get(p), v = get(r); return u == null && v == null ? 0 : u == null ? 1 : v == null ? -1 : (u < v ? -1 : u > v ? 1 : 0) * dir; };
    const SORTS = {
      name: byName, no: (p, r) => p.a.no - r.a.no,
      created: nullsLast(p => time(p.a.createdAt), -1), updated: nullsLast(p => time(p.a.updatedAt), -1),
      waiting: nullsLast(p => time(p.a.waitingSince)), decided: nullsLast(p => time(p.a.decidedAt), -1),
      grade: nullsLast(p => gradeRank(p.a.grade)), stage: (p, r) => STAGE_KEYS.indexOf(p.a.stage) - STAGE_KEYS.indexOf(r.a.stage),
      yeshiva: nullsLast(p => yeshivaKey(p.a.yeshiva) || null), since: nullsLast(p => (queue?.since ? time(queue.since(p.a, p.x)) : null)),
      relevance: (p, r) => (hits?.get(r.a.id) ?? 0) - (hits?.get(p.a.id) ?? 0),
    };
    const wanted = f.sort ?? (hits ? 'relevance' : queue?.since ? 'since' : 'name');
    const desc = wanted.startsWith('-');
    const sorter = SORTS[desc ? wanted.slice(1) : wanted];
    if (!sorter) throw fail(400, 'מיון לא מוכר');
    rows.sort((p, r) => (desc ? -sorter(p, r) : sorter(p, r)) || byName(p, r));
    return { rows, queue, sort: wanted };
  }
  /** המונים של התורים של חלק ההתאמות (המלצות ורשומות מהמשרד שלא שויכו, חשד לכפילות) */
  async function matchCounts(season) {
    try { const c = await ctx.match?.counts?.(season); if (c) return c; } catch { /* נופלים לספירה ישירה */ }
    const one = async (sql, params) => { try { return (await db.query(sql, params)).rows[0]?.n ?? 0; } catch { return 0; } };
    return {
      unmatchedRecommendations: await one(`SELECT count(*)::int AS n FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE f.kind = 'recommendation' AND s.status = 'submitted' AND s.applicant_id IS NULL AND s.season = $1`, [season]),
      unmatchedOffice: await one('SELECT count(*)::int AS n FROM adm_office_records WHERE applicant_id IS NULL AND season = $1', [season]),
      duplicates: await one(`SELECT count(*)::int AS n FROM adm_suggestions WHERE kind = 'duplicate' AND status = 'open'`, []),
    };
  }
  function queueCounts(all, settings, at) {
    return QUEUES.map(queue => {
      const inside = all.filter(({ a, x }) => queue.test(a, x, settings, at));
      const oldest = queue.since ? inside.map(({ a, x }) => queue.since(a, x)).filter(Boolean).map(v => new Date(v).getTime()).sort((u, v) => u - v)[0] ?? null : null;
      return { key: queue.key, label: queue.label, hint: queue.hint, count: inside.length, oldest: oldest ? new Date(oldest).toISOString() : null,
        tone: inside.length ? toneOf(queue, oldest, settings, at) : null };
    });
  }

  // ===== שבעת השלבים של התיק, עם תאריכים ומי =====
  function stepsOf(a, facts, subs = []) {
    const firstOf = kind => subs.filter(s => s.kind === kind && s.status === 'submitted').map(s => s.submittedAt).filter(Boolean).sort()[0] ?? null;
    const accepted = isAccepted(a);
    const conds = a.conditions ?? [];
    const open = openConditions(a);
    const check = placementCheck(a);
    const office = ['office', 'both'].includes(a.track);
    const union = ['union', 'both'].includes(a.track);
    const steps = [];
    steps.push({ key: 'questionnaire', label: 'שאלון', state: facts.questionnaires ? 'done' : 'wait', at: iso(firstOf('applicant')),
      note: !facts.questionnaires ? 'המועמד עוד לא מילא את טופס הרישום' : [facts.questionnaires > 1 ? `מילא ${facts.questionnaires} פעמים` : null, facts.verified ? null : 'פרטי הקשר לא אומתו'].filter(Boolean).join(' · ') || null,
      warn: !!facts.questionnaires && !facts.verified });
    steps.push({ key: 'recommendation', label: 'המלצה', state: facts.recommendations ? 'done' : 'wait', at: iso(firstOf('recommendation')),
      note: !facts.recommendations ? 'עוד לא התקבלה המלצה מראש הישיבה' : facts.recommendations > 1 ? `${facts.recommendations} המלצות` : null });
    steps.push({ key: 'track', label: 'המשרד הגשמי או האיגוד',
      state: !a.track ? 'wait' : a.track === 'none' ? 'skip' : office && !facts.office ? 'wait' : 'done',
      note: !a.track ? 'עוד לא ידוע דרך מי הלינה והתשלום' : a.track === 'none' ? 'בלי לינה (סידור עצמי)'
        : [office ? (facts.office ? 'נרשם באתר המשרד הגשמי' : 'עוד לא נמצא רישום שלו באתר המשרד הגשמי') : null, union ? 'דרך איגוד תלמידי הקבוצה' : null].filter(Boolean).join(' · ') });
    steps.push({ key: 'accepted', label: accepted ? decisionLabel(a.decision) : a.decision ? decisionLabel(a.decision) : 'החלטה', state: accepted ? 'done' : a.decision ? 'out' : 'wait',
      at: iso(a.decidedAt), by: a.decidedBy, note: a.decision ? (a.decisionNote || null) : a.grade ? `דורג ${a.grade}, ממתין להחלטה` : 'עוד לא דורג',
      lines: accepted ? [
        office ? { what: 'officeAccepted', label: 'סומן Accepted במשרד הגשמי', done: !!a.officeAcceptedAt, at: iso(a.officeAcceptedAt), by: a.officeAcceptedBy } : null,
        union ? { what: 'unionReported', label: 'דווח לאיגוד', done: !!a.unionReportedAt, at: iso(a.unionReportedAt), by: a.unionReportedBy } : null,
      ].filter(Boolean) : [] });
    steps.push({ key: 'conditions', label: 'תנאים', state: !conds.length ? 'skip' : open.length ? (blockingConditions(a).length ? 'blocked' : 'wait') : 'done',
      note: !conds.length ? (a.decision === 'conditional' ? 'התקבל בתנאי, ועוד לא נרשם תנאי' : 'אין תנאים') : null,
      lines: conds.map(c => ({ conditionId: c.id, kind: c.kind, done: c.status !== 'open', waived: c.status === 'waived', blocks: c.status === 'open' && c.blocks !== 'none', at: iso(c.doneAt), by: c.doneBy,
        label: [c.text || CONDITION_KINDS.find(k => k.key === c.kind)?.label || 'תנאי',
          c.kind === 'deposit' && c.amount != null ? moneyText(c.amount, c.currency) : null,
          c.signed ? `נחתם באתר: ${c.signed.name} (${c.signed.role === 'student' ? 'תלמיד' : 'הורה'})` : c.status === 'open' && signableOnline(c) ? (c.signer === 'student' ? 'ממתין לחתימת התלמיד באתר' : 'ממתין לחתימת ההורים באתר') : null].filter(Boolean).join(' · ') })) });
    steps.push({ key: 'arrival', label: 'הגעה ואסיפת היכרות', state: a.assemblyAt ? 'done' : a.arrivedAt ? 'part' : 'wait',
      lines: [
        { what: 'arrived', label: 'הגיע לישיבה', done: !!a.arrivedAt, at: iso(a.arrivedAt), by: a.arrivedBy },
        { what: 'assembly', label: 'השתתף באסיפת ההיכרות', done: !!a.assemblyAt, at: iso(a.assemblyAt), by: a.assemblyBy },
        { label: 'טופס ההיכרות נסרק לתיק', done: !!a.introFile, fileId: a.introFile ?? null },
      ] });
    steps.push({ key: 'approved', label: 'מאושר לשיבוץ', state: a.approvedAt ? 'done' : a.hold || (a.assemblyAt && accepted) ? 'blocked' : 'wait', at: iso(a.approvedAt), by: a.approvedBy,
      note: a.approvedAt ? null : check.blockers.join(' · ') || null, blockers: a.approvedAt ? [] : check.blockers, hold: !!a.hold, holdNote: a.holdNote ?? null, canApprove: !a.approvedAt && check.ok });
    return steps;
  }

  // ===== כתיבה: עטיפה אחת לכל פעולה על מועמדים =====
  function idsOf(body) {
    const ids = body?.ids ?? (body?.id != null ? [body.id] : null);
    if (!Array.isArray(ids) || !ids.length) throw fail(400, 'לא נבחרו מועמדים');
    if (ids.length > MAX_IDS) throw fail(400, `אפשר עד ${MAX_IDS} מועמדים בפעולה אחת`);
    if (!ids.every(id => typeof id === 'string' && /^[\w-]{1,40}$/.test(id))) throw fail(400, 'מזהה מועמד לא תקין');
    return [...new Set(ids)];
  }
  const oneId = body => { const id = body?.id; if (typeof id !== 'string' || !/^[\w-]{1,40}$/.test(id)) throw fail(400, 'חסר מזהה מועמד'); return id; };
  /**
   * מריץ פעולה על כל מועמד בנפרד (כל אחד בטרנזקציה משלו), מחשב מחדש את התיק ומודיע לשאר החלקים.
   * fn(q, a) מחזיר { emits?: [[kind, data]], ...פרטים לתשובה }, או זורק שגיאה עם status < 500 שנרשמת כתשובה למועמד הזה בלבד.
   */
  async function forEach(ids, me, fn, { compute = true } = {}) {
    const results = [];
    for (const id of ids) {
      try {
        let before = null;
        const out = await db.tx(async q => {
          const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
          if (!row) throw fail(404, 'המועמד לא נמצא');
          before = applicantOut(row);
          if (before.mergedInto) throw fail(409, 'התיק מוזג לתיק אחר');
          return (await fn(q, before)) ?? {};
        });
        const { emits = [], ...extra } = out;
        let after = null;
        if (compute) {
          after = await recompute(db, id, { now, userId: me.id });
          if (after && !before.approvedAt && after.approvedAt) emits.push(['placement.approved', { auto: after.approvedBy === 'auto' }]);
        }
        for (const [kind, data] of emits) await ctx.emit(kind, id, data ?? {});
        results.push({ id, ok: true, ...(after ? { stage: after.stage, approved: !!after.approvedAt } : {}), ...extra });
      } catch (error) {
        if (!error.status || error.status >= 500) throw error;
        results.push({ id, ok: false, error: error.message });
      }
    }
    const ok = results.filter(r => r.ok).length;
    return { results, ok, failed: results.length - ok };
  }
  const setCols = (q, id, set) => {
    const cols = Object.keys(set);
    return q.query(`UPDATE adm_applicants SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...cols.map(c => set[c])]);
  };
  function newCondition(input, me) {
    const kind = KIND_KEYS.includes(input?.kind) ? input.kind : null;
    if (!kind) throw fail(400, 'סוג התנאי לא מוכר');
    const text = str(input.text, 300) || DEFAULT_TEXT[kind];
    if (!text) throw fail(400, 'צריך לכתוב מהו התנאי');
    const blocks = input.blocks === false || input.blocks === 'none' ? 'none' : 'placement';
    const status = ['open', 'done', 'waived'].includes(input.status) ? input.status : 'open';
    const signer = input.signer == null ? 'parent' : cleanSigner(input.signer);
    const deposit = kind === 'deposit';
    return { id: `c-${newId(6)}`, kind, text, blocks, status, note: str(input.note, 1000), doneAt: status === 'open' ? null : now().toISOString(), doneBy: status === 'open' ? null : me.id, fileId: null,
      signer, terms: deposit ? '' : cleanTerms(input.terms), signable: kind === 'terms' || (kind === 'other' && input.signable === true),
      ...(deposit ? { amount: cleanAmount(input.amount), currency: cleanCurrency(input.currency) } : {}) };
  }
  /** נתוני האירוע של תנאי: מי חותם (כשהתנאי נחתם באתר), או סכום המשכון */
  const signWords = c => (signableOnline(c) ? { online: true, signer: c.signer ?? 'parent' } : c.kind === 'deposit' && c.amount != null ? { amount: c.amount, currency: c.currency ?? 'ILS' } : {});
  /** הוספת תנאי לתיק בתוך טרנזקציה. מי שכבר "התקבל" הופך ל"התקבל בתנאי". */
  async function addCondition(q, a, input, me, emits) {
    if ((a.conditions ?? []).length >= 20) throw fail(400, 'יותר מדי תנאים בתיק אחד');
    const c = newCondition(input, me);
    const set = { conditions: JSON.stringify([...(a.conditions ?? []), c]) };
    if (a.decision === 'accepted') {
      set.decision = 'conditional';
      await logEvent(q, a.id, 'decision.set', { decision: 'conditional', from: 'accepted', note: 'נוסף תנאי' }, { userId: me.id });
      emits.push(['decision.set', { decision: 'conditional', by: me.id }]);
    }
    await setCols(q, a.id, set);
    await logEvent(q, a.id, 'condition.added', { id: c.id, kind: c.kind, text: c.text, blocks: c.blocks, ...signWords(c) }, { userId: me.id });
    emits.push(['condition.added', { id: c.id }]);
    if (c.status === 'done') { await logEvent(q, a.id, 'condition.done', { id: c.id, kind: c.kind, text: c.text }, { userId: me.id }); emits.push(['condition.done', { id: c.id }]); }
    a.conditions = [...(a.conditions ?? []), c];
    if (set.decision) a.decision = set.decision;
    return c;
  }
  async function setDecision(q, a, decision, note, me, emits) {
    if (decision === a.decision && (note ?? '') === (a.decisionNote ?? '')) return false;
    await setCols(q, a.id, { decision, decision_note: note || null, decided_by: decision ? me.id : null, decided_at: decision ? now().toISOString() : null });
    await logEvent(q, a.id, 'decision.set', { decision, from: a.decision, note: note || '' }, { userId: me.id });
    await admAudit(q, me, 'decision', a.id, { decision, note: note || null }, { decision: a.decision });
    emits.push(['decision.set', { decision, by: me.id }]);
    a.decision = decision;
    return true;
  }

  const routes = {
    'GET /api/admissions/list': async ({ me, url }) => {
      needAdm(me, 'view');
      const settings = await admSettings(db);
      const f = parseFilter(url, settings);
      const at = now().getTime();
      const all = await loadSeason(f.season);
      const { rows, queue, sort } = applyFilter(all, f, { settings, me, at });
      const byStage = Object.fromEntries(STAGE_KEYS.map(k => [k, 0]));
      const yeshivot = new Map();
      const tags = new Map();
      for (const { a } of all) {
        if (byStage[a.stage] != null) byStage[a.stage]++;
        const key = yeshivaKey(a.yeshiva);
        if (key) { const y = yeshivot.get(key) ?? { key, count: 0, spellings: new Map() }; y.count++; y.spellings.set(a.yeshiva, (y.spellings.get(a.yeshiva) ?? 0) + 1); yeshivot.set(key, y); }
        for (const t of a.tags ?? []) tags.set(t, (tags.get(t) ?? 0) + 1);
      }
      const queues = queueCounts(all, settings, at);
      const mc = await matchCounts(f.season);
      const start = (f.page - 1) * f.size;
      return {
        season: f.season, total: rows.length, page: f.page, size: f.size, sort,
        ids: rows.map(r => r.a.id),
        rows: rows.slice(start, start + f.size).map(r => {
          const out = summary(r);
          if (queue?.since) { out.since = iso(queue.since(r.a, r.x)); out.sinceTone = toneOf(queue, out.since, settings, at); }
          return out;
        }),
        counts: { all: all.length, byStage, queues: Object.fromEntries(queues.map(x => [x.key, x.count])) },
        queues,
        matchQueues: [
          { key: 'match-recommendations', label: 'המלצות שלא שויכו למועמד', count: Number(mc.unmatchedRecommendations ?? 0), link: '/admissions/match?kind=submission' },
          { key: 'match-office', label: 'רשומות מהמשרד בלי מועמד', count: Number(mc.unmatchedOffice ?? 0), link: '/admissions/match?kind=office' },
          { key: 'match-duplicates', label: 'חשד לכפילות', count: Number(mc.duplicates ?? 0), link: '/admissions/match?kind=duplicate' },
        ],
        yeshivot: [...yeshivot.values()].map(y => ({ key: y.key, label: [...y.spellings.entries()].sort((u, v) => v[1] - u[1] || u[0].length - v[0].length)[0][0], count: y.count }))
          .sort((u, v) => v.count - u.count || u.label.localeCompare(v.label, 'he')),
        tags: [...tags.entries()].sort((u, v) => v[1] - u[1]).map(([tag, count]) => ({ tag, count })),
        staff: await staffList(), seasons: settings.seasons, slaDays: settings.slaDays,
      };
    },

    'GET /api/admissions/applicant': async ({ me, url }) => {
      needAdm(me, 'any');
      const id = url?.searchParams.get('id');
      if (!id) throw fail(400, 'חסר מזהה מועמד');
      if (!/^[\w-]{1,40}$/.test(id)) throw fail(404, 'המועמד לא נמצא');
      const row = (await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0];
      if (!row) throw fail(404, 'המועמד לא נמצא');
      const a = applicantOut(row);
      const full = admCan(me, 'view');
      const subs = (await db.query(`SELECT s.id, s.form_id, s.form_version, s.status, s.submitted_at, s.created_at, s.link_state, s.source, s.contacts, s.ident, f.title, f.kind
        FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.applicant_id = $1 AND s.status <> 'withdrawn' ORDER BY s.submitted_at NULLS LAST, s.created_at`, [id])).rows
        .map(s => ({ id: s.id, formId: s.form_id, formTitle: s.title, kind: s.kind, version: s.form_version, status: s.status, submittedAt: iso(s.submitted_at), linkState: s.link_state, source: s.source,
          verified: (s.contacts ?? []).some(c => c.verifiedAt), by: s.kind === 'recommendation' ? (s.ident?.recName ?? null) : null }));
      if (!full) {
        // דירוג בלבד: זהות, תמונה, הטפסים, ההמלצה והדרגה. בלי פרטי קשר, החלטות, תנאים, תכתובת והיסטוריה.
        const pick = ['id', 'no', 'season', 'firstName', 'lastName', 'nickname', 'birthDate', 'city', 'yeshiva', 'photoFile', 'grade', 'gradeNote', 'gradeHint', 'gradedBy', 'gradedAt'];
        return { partial: 'grade', applicant: Object.fromEntries(pick.map(k => [k, a[k]])), submissions: subs.filter(s => s.status === 'submitted') };
      }
      const facts = await applicantFacts(db, id);
      const events = (await db.query('SELECT id, at, actor, user_id, kind, data FROM adm_events WHERE applicant_id = $1 ORDER BY at DESC, id DESC LIMIT 200', [id])).rows
        .map(e => ({ id: Number(e.id), at: iso(e.at), actor: e.actor, userId: e.user_id, kind: e.kind, data: e.data ?? {} }));
      const files = (await db.query('SELECT id, kind, filename, mime, size, created_at FROM adm_files WHERE applicant_id = $1 ORDER BY created_at', [id])).rows
        .map(f => ({ id: f.id, kind: f.kind, filename: f.filename, mime: f.mime, size: Number(f.size), createdAt: iso(f.created_at) }));
      let student = null;
      if (a.studentId) {
        const s = (await db.query('SELECT id, last_name, first_name FROM students WHERE id = $1', [a.studentId])).rows[0];
        student = s ? { id: s.id, name: `${s.last_name} ${s.first_name}`.trim() } : { id: a.studentId, name: null };
      }
      let mergedInto = null;
      if (a.mergedInto) { const m = (await db.query('SELECT id, no, first_name, last_name FROM adm_applicants WHERE id = $1', [a.mergedInto])).rows[0]; mergedInto = m ? { id: m.id, no: m.no, name: `${m.last_name} ${m.first_name}`.trim() } : null; }
      const out = { ...a };
      for (const k of ['createdAt', 'updatedAt', 'gradedAt', 'decidedAt', 'officeAcceptedAt', 'unionReportedAt', 'arrivedAt', 'assemblyAt', 'approvedAt', 'handedAt', 'waitingSince', 'lastInAt', 'lastOutAt']) out[k] = iso(a[k]);
      return { applicant: out, submissions: subs, events, files, staff: await staffList(), student, mergedInto, placement: placementCheck(a), facts: { ...facts, firstSubmittedAt: iso(facts.firstSubmittedAt) },
        steps: stepsOf(a, facts, subs), suggestion: suggestionFor(await rulesNow(), a), yeshivaKey: yeshivaKey(a.yeshiva) };
    },

    // פתיחת תיק ידנית, או עריכת פרטים. כל שינוי נרשם בהיסטוריה: מה היה ומה נהיה.
    'POST /api/admissions/applicant/save': async ({ me, body }) => {
      needAdm(me, 'manage');
      const fields = body?.fields;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw fail(400, 'לא נשלחו פרטים');
      const unknown = Object.keys(fields).filter(k => !FIELDS[k]);
      if (unknown.length) throw fail(400, `שדה לא מוכר: ${unknown[0].slice(0, 30)}`);
      const staffIds = new Set(fields.assignedTo ? (await staffList()).map(u => u.id) : []);
      const clean = Object.fromEntries(Object.keys(fields).map(k => [k, cleanField(k, fields[k], staffIds)]));
      const settings = await admSettings(db);
      if (body.id == null) {
        if (!clean.firstName && !clean.lastName) throw fail(400, 'צריך לכתוב לפחות שם פרטי או שם משפחה');
        const season = typeof body.season === 'string' && settings.seasons.some(s => s.id === body.season) ? body.season : settings.season;
        const id = await db.tx(async q => {
          const ident = Object.fromEntries(Object.entries(clean).filter(([k, v]) => !['track', 'assignedTo', 'tags', 'note', 'yeshivaId'].includes(k) && v != null && v !== ''));
          const a = await createApplicant(q, { season, ident, createdBy: me.id, source: 'staff', actor: 'staff' });
          const set = {};
          for (const k of ['track', 'assignedTo', 'tags', 'note', 'yeshivaId']) if (clean[k] != null && !(Array.isArray(clean[k]) && !clean[k].length)) set[columnOf(k)] = clean[k];
          if (Object.keys(set).length) await setCols(q, a.id, set);
          await admAudit(q, me, 'applicant.create', a.id, { name: applicantName(a), season });
          return a.id;
        });
        const a = await recompute(db, id, { now, userId: me.id });
        return { applicant: a, created: true };
      }
      const id = oneId(body);
      const done = await forEach([id], me, async (q, a) => {
        const set = {};
        const changes = [];
        const emits = [];
        for (const [key, value] of Object.entries(clean)) {
          const old = a[key] ?? (Array.isArray(value) ? [] : null);
          const same = Array.isArray(value) ? JSON.stringify(value) === JSON.stringify(old ?? []) : (value ?? '') === (old ?? '');
          if (same) continue;
          set[columnOf(key)] = value;
          if (!['assignedTo', 'tags', 'track'].includes(key)) changes.push({ field: key, label: FIELDS[key][0], from: showValue(key, old), to: showValue(key, value) });
        }
        if (!Object.keys(set).length) return { unchanged: true };
        // הרשימות phones / emails מחזיקות את כל פרטי הקשר הידועים: מספר שתוקן יוצא מהן, והחדש נכנס
        for (const [listKey, singles] of [['phones', ['phone', 'fatherPhone', 'motherPhone']], ['emails', ['email', 'fatherEmail', 'motherEmail']]]) {
          if (![listKey, ...singles].some(k => k in clean)) continue;
          const next = { ...a, ...clean };
          const replaced = singles.filter(k => k in clean && a[k] && a[k] !== clean[k]).map(k => a[k]);
          const stillUsed = new Set(singles.map(k => next[k]).filter(Boolean));
          const base = (listKey in clean ? clean[listKey] : a[listKey] ?? []).filter(v => !replaced.includes(v) || stillUsed.has(v));
          set[listKey] = [...new Set([...base, ...stillUsed])];
        }
        await setCols(q, a.id, set);
        if (changes.length) await logEvent(q, a.id, 'fields.changed', { changes }, { userId: me.id });
        if ('track' in clean && set.track !== undefined) { await logEvent(q, a.id, 'track.set', { track: clean.track, from: a.track }, { userId: me.id }); emits.push(['track.set', { track: clean.track }]); }
        if ('assignedTo' in clean && set.assigned_to !== undefined) await logEvent(q, a.id, 'assigned', { to: clean.assignedTo, from: a.assignedTo }, { userId: me.id });
        if ('tags' in clean && set.tags !== undefined) await logEvent(q, a.id, 'tags.changed', { add: clean.tags.filter(t => !(a.tags ?? []).includes(t)), remove: (a.tags ?? []).filter(t => !clean.tags.includes(t)) }, { userId: me.id });
        await admAudit(q, me, 'applicant.save', a.id, Object.fromEntries(Object.keys(set).map(c => [c, set[c]])), Object.fromEntries(changes.map(c => [c.field, c.from])));
        return { emits, changed: Object.keys(set).length };
      });
      if (!done.results[0].ok) throw fail(done.results[0].error === 'המועמד לא נמצא' ? 404 : 409, done.results[0].error);
      return { applicant: applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]), ...done.results[0] };
    },

    // החלטה למועמד אחד או לרבים. condition: תנאי שנוסף יחד עם "התקבל בתנאי".
    'POST /api/admissions/decision': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const decision = body.decision ?? null;
      if (decision !== null && !DECISION_KEYS.includes(decision)) throw fail(400, 'החלטה לא מוכרת');
      const note = str(body.note, 1000);
      if (body.condition != null && decision !== 'conditional') throw fail(400, 'תנאי מוסיפים רק יחד עם "התקבל בתנאי"');
      if (body.condition != null) newCondition(body.condition, me);       // בדיקה מראש, לפני שנוגעים במועמד הראשון
      return forEach(ids, me, async (q, a) => {
        const emits = [];
        const changed = await setDecision(q, a, decision, note, me, emits);
        let condition = null;
        if (body.condition != null) condition = await addCondition(q, a, body.condition, me, emits);
        return { emits, changed, decision, ...(condition ? { conditionId: condition.id } : {}) };
      });
    },

    // קביעת שלב ידנית (stage), או חזרה לחישוב האוטומטי (stage: null)
    'POST /api/admissions/stage': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const stage = body.stage ?? null;
      if (stage !== null && !STAGE_KEYS.includes(stage)) throw fail(400, 'שלב לא מוכר');
      return forEach(ids, me, async (q, a) => {
        if (stage === null && !a.stageManual) return { unchanged: true };
        await setCols(q, a.id, stage === null ? { stage_manual: false } : { stage, stage_manual: true });
        await logEvent(q, a.id, 'stage.manual', { stage, from: a.stage }, { userId: me.id });
        await admAudit(q, me, 'stage', a.id, { stage, manual: stage !== null }, { stage: a.stage, manual: !!a.stageManual });
        return {};
      });
    },

    // תנאי קבלה: הוספה (בלי condition.id; אפשר לכמה מועמדים), או עדכון של תנאי קיים (מולא / ויתרנו / נפתח מחדש / נוסח)
    'POST /api/admissions/condition': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const input = body.condition;
      if (!input || typeof input !== 'object') throw fail(400, 'לא נשלח תנאי');
      if (input.id == null) {
        newCondition(input, me);
        return forEach(ids, me, async (q, a) => { const emits = []; const c = await addCondition(q, a, input, me, emits); return { emits, conditionId: c.id }; });
      }
      if (ids.length !== 1) throw fail(400, 'תנאי קיים מעדכנים למועמד אחד בכל פעם');
      if (input.kind != null && !KIND_KEYS.includes(input.kind)) throw fail(400, 'סוג התנאי לא מוכר');
      if (input.status != null && !['open', 'done', 'waived'].includes(input.status)) throw fail(400, 'מצב התנאי לא מוכר');
      const signer = input.signer == null ? undefined : cleanSigner(input.signer);
      const terms = input.terms == null ? undefined : cleanTerms(input.terms);
      const amount = input.amount === undefined ? undefined : cleanAmount(input.amount);
      const currency = input.currency == null ? undefined : cleanCurrency(input.currency);
      return forEach(ids, me, async (q, a) => {
        const list = [...(a.conditions ?? [])];
        const i = list.findIndex(c => c.id === input.id);
        if (i < 0) throw fail(404, 'התנאי לא נמצא בתיק');
        const old = list[i];
        const next = { ...old };
        if (input.kind != null) next.kind = input.kind;
        if (input.text != null) next.text = str(input.text, 300) || old.text;
        if (input.blocks != null) next.blocks = input.blocks === false || input.blocks === 'none' ? 'none' : 'placement';
        if (input.note != null) next.note = str(input.note, 1000);
        // הנוסח לחתימה, ומי חותם. מה שכבר נחתם (signed, termsSnapshot) לא משתנה כאן לעולם.
        if (signer !== undefined) next.signer = signer;
        if (terms !== undefined) next.terms = terms;
        if (input.signable != null || input.kind != null) next.signable = next.kind === 'terms' || (next.kind === 'other' && (input.signable ?? old.signable) === true);
        // סכום המשכון ומטבעו: רק במשכון (תנאי שהפך לסוג אחר מאבד אותם)
        // (שמירה בלי שינוי של משכון ישן, שאין בו סכום, לא נרשמת כשינוי)
        if (next.kind === 'deposit') {
          if (amount !== undefined && !(amount === null && old.amount == null)) next.amount = amount;
          if (currency !== undefined && (next.amount != null || old.currency != null)) next.currency = currency;
          if (next.amount != null && next.currency == null) next.currency = 'ILS';
        } else { delete next.amount; delete next.currency; }
        let cleared = false;
        if (input.status != null && input.status !== old.status) {
          next.status = input.status;
          next.doneAt = input.status === 'open' ? null : now().toISOString();
          next.doneBy = input.status === 'open' ? null : me.id;
          // נפתח מחדש אחרי חתימה באתר: מבקשים חתימה חדשה. החתימה הקודמת והנוסח שנחתם נשמרים בתיק (signedBefore).
          if (input.status === 'open' && old.signed) {
            next.signedBefore = [...(old.signedBefore ?? []), { ...old.signed, termsSnapshot: old.termsSnapshot ?? '' }].slice(-5);
            delete next.signed;
            delete next.termsSnapshot;
            cleared = true;
          }
        }
        if (JSON.stringify(next) === JSON.stringify(old)) return { unchanged: true };
        list[i] = next;
        await setCols(q, a.id, { conditions: JSON.stringify(list) });
        const emits = [];
        if (next.status !== old.status && next.status === 'done') { await logEvent(q, a.id, 'condition.done', { id: next.id, kind: next.kind, text: next.text, ...(next.kind === 'deposit' && next.amount != null ? { amount: next.amount, currency: next.currency } : {}) }, { userId: me.id }); emits.push(['condition.done', { id: next.id }]); }
        else await logEvent(q, a.id, 'condition.changed', { id: next.id, kind: next.kind, text: next.text, status: next.status !== old.status ? next.status : undefined, blocks: next.blocks,
          ...(next.terms !== old.terms ? { termsChanged: true } : {}), ...(cleared ? { signatureCleared: true } : {}),
          ...(next.kind === 'deposit' && next.amount !== old.amount ? { amount: next.amount, currency: next.currency } : {}) }, { userId: me.id });
        await admAudit(q, me, 'condition', a.id, next, old);
        return { emits, conditionId: next.id };
      });
    },
    'POST /api/admissions/condition/remove': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = oneId(body);
      if (typeof body.conditionId !== 'string') throw fail(400, 'חסר מזהה התנאי');
      return forEach([id], me, async (q, a) => {
        const old = (a.conditions ?? []).find(c => c.id === body.conditionId);
        if (!old) throw fail(404, 'התנאי לא נמצא בתיק');
        await setCols(q, a.id, { conditions: JSON.stringify(a.conditions.filter(c => c.id !== old.id)) });
        await logEvent(q, a.id, 'condition.removed', { id: old.id, kind: old.kind, text: old.text }, { userId: me.id });
        await admAudit(q, me, 'condition.remove', a.id, null, old);
        return {};
      });
    },

    // בקשת השלמה: המועמד רואה אותה באזור האישי שלו באתר. items: מזהי השאלות שביקשנו להשלים.
    'POST /api/admissions/request': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const text = str(body.text, 2000);
      const items = body.items == null ? [] : body.items;
      if (!Array.isArray(items) || items.length > 60 || !items.every(i => typeof i === 'string' && /^[\w-]{1,24}$/.test(i))) throw fail(400, 'רשימת השאלות לא תקינה');
      if (!text && !items.length) throw fail(400, 'צריך לכתוב מה מבקשים, או לבחור שאלות');
      return forEach(ids, me, async (q, a) => {
        if ((a.requests ?? []).length >= 30) throw fail(400, 'יותר מדי בקשות השלמה בתיק אחד');
        const r = { id: `rq-${newId(6)}`, text, items: [...new Set(items)], at: now().toISOString(), by: me.id, doneAt: null };
        await setCols(q, a.id, { requests: JSON.stringify([...(a.requests ?? []), r]) });
        await logEvent(q, a.id, 'request.added', { id: r.id, text, items: r.items }, { userId: me.id });
        return { emits: [['request.added', { id: r.id }]], requestId: r.id };
      });
    },
    'POST /api/admissions/request/done': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = oneId(body);
      if (typeof body.requestId !== 'string') throw fail(400, 'חסר מזהה הבקשה');
      const done = body.done !== false;
      return forEach([id], me, async (q, a) => {
        const list = [...(a.requests ?? [])];
        const i = list.findIndex(r => r.id === body.requestId);
        if (i < 0) throw fail(404, 'הבקשה לא נמצאה בתיק');
        if (!!list[i].doneAt === done) return { unchanged: true };
        list[i] = { ...list[i], doneAt: done ? now().toISOString() : null };
        await setCols(q, a.id, { requests: JSON.stringify(list) });
        await logEvent(q, a.id, done ? 'request.done' : 'request.added', { id: list[i].id, text: list[i].text, reopened: !done || undefined }, { userId: me.id });
        return { emits: [[done ? 'request.done' : 'request.added', { id: list[i].id }]] };
      });
    },

    // אבני דרך: הגיע, השתתף באסיפה, סומן במשרד, דווח לאיגוד, אישור ידני לשיבוץ, עצירה ידנית. value: false מבטל.
    'POST /api/admissions/milestone': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const what = body.what;
      if (!['arrived', 'assembly', 'officeAccepted', 'unionReported', 'approved', 'hold'].includes(what)) throw fail(400, 'פעולה לא מוכרת');
      const value = body.value !== false;
      const note = str(body.note, 500);
      let phone = null;
      if (body.phone != null && body.phone !== '') { phone = normPhone(body.phone); if (!phone) throw fail(400, 'מספר הטלפון לא תקין'); }
      const settings = await admSettings(db);
      const stamp = now().toISOString();
      return forEach(ids, me, async (q, a) => {
        const emits = [];
        if (what === 'arrived') {
          if (value === !!a.arrivedAt) return { unchanged: true };
          await setCols(q, a.id, { arrived_at: value ? stamp : null, arrived_by: value ? me.id : null });
          await logEvent(q, a.id, 'arrived', { value, note }, { userId: me.id });
          if (value) emits.push(['arrived', {}]);
        } else if (what === 'assembly') {
          if (value === !!a.assemblyAt && !phone) return { unchanged: true };
          const set = value ? { assembly_at: a.assemblyAt ?? stamp, assembly_by: a.assemblyBy ?? me.id } : { assembly_at: null, assembly_by: null };
          if (value && !a.arrivedAt) { set.arrived_at = stamp; set.arrived_by = me.id; await logEvent(q, a.id, 'arrived', { value: true }, { userId: me.id }); emits.push(['arrived', {}]); }
          if (value && phone) { set.assembly_phone = phone; set.phones = [...new Set([...(a.phones ?? []), phone])]; }
          await setCols(q, a.id, set);
          if (value !== !!a.assemblyAt) { await logEvent(q, a.id, 'assembly', { value, note }, { userId: me.id }); if (value) emits.push(['assembly', {}]); }
        } else if (what === 'officeAccepted') {
          if (value === !!a.officeAcceptedAt) return { unchanged: true };
          await setCols(q, a.id, { office_accepted_at: value ? stamp : null, office_accepted_by: value ? me.id : null });
          await logEvent(q, a.id, 'office.accepted', { value, manual: true, note }, { userId: me.id });
          await admAudit(q, me, 'office.marked', a.id, { value, note: note || null });
          if (value) emits.push(['office.accepted', { manual: true }]);
        } else if (what === 'unionReported') {
          if (value === !!a.unionReportedAt) return { unchanged: true };
          await setCols(q, a.id, { union_reported_at: value ? stamp : null, union_reported_by: value ? me.id : null });
          await logEvent(q, a.id, 'union.reported', { value, note }, { userId: me.id });
        } else if (what === 'hold') {
          if (value === !!a.hold && note === (a.holdNote ?? '')) return { unchanged: true };
          await setCols(q, a.id, { hold: value, hold_note: value ? note || null : null });
          await logEvent(q, a.id, 'hold.set', { on: value, note }, { userId: me.id });
          await admAudit(q, me, 'hold', a.id, { hold: value, note: note || null }, { hold: !!a.hold });
        } else {
          // אישור ידני לשיבוץ. האישור מחזיק רק כשאין מה שמעכב: מי שרוצה לאשר למרות תנאי פתוח מוותר על התנאי או מסמן שהוא לא מעכב.
          if (value) {
            if (a.approvedAt) return { unchanged: true };
            const check = placementCheck(a);
            if (!check.ok) throw fail(409, `אי אפשר לאשר לשיבוץ: ${check.blockers.join(', ')}`);
            await setCols(q, a.id, { approved_at: stamp, approved_by: me.id });
            await logEvent(q, a.id, 'placement.approved', { auto: false, note }, { userId: me.id });
            await admAudit(q, me, 'approve', a.id, { approved: true, note: note || null });
            emits.push(['placement.approved', { auto: false }]);
          } else {
            if (!a.approvedAt) return { unchanged: true };
            if (settings.autoApprove) throw fail(409, 'האישור לשיבוץ נקבע אוטומטית. כדי לעצור אותו, סמן "עצירה ידנית" וכתוב את הסיבה.');
            await setCols(q, a.id, { approved_at: null, approved_by: null });
            await logEvent(q, a.id, 'placement.revoked', { blockers: [note || 'בוטל ידנית'] }, { userId: me.id });
            await admAudit(q, me, 'approve', a.id, { approved: false, note: note || null });
          }
        }
        return { emits };
      });
    },

    'POST /api/admissions/assign': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const userId = body.userId ?? null;
      const staff = await staffList();
      const user = userId == null ? null : staff.find(u => u.id === userId);
      if (userId != null && !user) throw fail(400, 'האחראי שנבחר אינו בצוות קבלת התלמידים');
      return forEach(ids, me, async (q, a) => {
        if ((a.assignedTo ?? null) === userId) return { unchanged: true };
        await setCols(q, a.id, { assigned_to: userId });
        await logEvent(q, a.id, 'assigned', { to: userId, toName: user?.name ?? null, from: a.assignedTo }, { userId: me.id });
        return {};
      }, { compute: false });
    },

    'POST /api/admissions/tags': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const add = cleanTags(body.add, 'תגיות להוספה');
      const remove = cleanTags(body.remove, 'תגיות להסרה');
      if (!add.length && !remove.length) throw fail(400, 'לא נבחרה תגית');
      return forEach(ids, me, async (q, a) => {
        const next = [...new Set([...(a.tags ?? []).filter(t => !remove.includes(t)), ...add])].slice(0, 20);
        const added = next.filter(t => !(a.tags ?? []).includes(t));
        const removed = (a.tags ?? []).filter(t => !next.includes(t));
        if (!added.length && !removed.length) return { unchanged: true };
        await setCols(q, a.id, { tags: next });
        await logEvent(q, a.id, 'tags.changed', { add: added, remove: removed }, { userId: me.id });
        return { tags: next };
      }, { compute: false });
    },

    // מסלול הלינה והתשלום: המשרד הגשמי, האיגוד, שניהם, או בלי לינה
    'POST /api/admissions/track': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const track = body.track ?? null;
      if (track !== null && !TRACK_KEYS.includes(track)) throw fail(400, 'מסלול לא מוכר');
      return forEach(ids, me, async (q, a) => {
        if ((a.track ?? null) === track) return { unchanged: true };
        await setCols(q, a.id, { track });
        await logEvent(q, a.id, 'track.set', { track, from: a.track }, { userId: me.id });
        return { emits: [['track.set', { track }]] };
      });
    },

    // הערה בהיסטוריה של התיק (לא נשלחת למועמד)
    'POST /api/admissions/note': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const text = str(body.text, 4000);
      if (!text) throw fail(400, 'ההערה ריקה');
      return forEach(ids, me, async (q, a) => { await logEvent(q, a.id, 'note', { text }, { userId: me.id }); await q.query('UPDATE adm_applicants SET updated_at = now() WHERE id = $1', [a.id]); return {}; }, { compute: false });
    },

    // מחיקה: רק תיק ריק (בלי טפסים, בלי תכתובת, בלי רשומה מהמשרד, ושלא נפתח כתלמיד). כל תיק אחר מסמנים "ביטל".
    'POST /api/admissions/delete': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = oneId(body);
      await db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!row) throw fail(404, 'המועמד לא נמצא');
        const n = async (sql) => (await q.query(sql, [id])).rows[0].n;
        const subs = await n('SELECT count(*)::int AS n FROM adm_submissions WHERE applicant_id = $1');
        const msgs = await n('SELECT count(*)::int AS n FROM adm_messages WHERE applicant_id = $1');
        const office = await n('SELECT count(*)::int AS n FROM adm_office_records WHERE applicant_id = $1');
        if (subs || msgs || office || row.student_id) {
          throw fail(409, `אי אפשר למחוק תיק שיש בו ${[subs ? 'טפסים' : null, msgs ? 'תכתובת' : null, office ? 'רשומה מהמשרד הגשמי' : null, row.student_id ? 'תלמיד שנפתח ממנו' : null].filter(Boolean).join(', ')}. אפשר לסמן שהמועמד ביטל.`);
        }
        await q.query('DELETE FROM adm_files WHERE applicant_id = $1', [id]);
        await q.query('DELETE FROM adm_events WHERE applicant_id = $1', [id]);
        await q.query(`DELETE FROM adm_suggestions WHERE kind = 'duplicate' AND source_id = $1`, [id]);
        await q.query('DELETE FROM adm_applicants WHERE id = $1', [id]);
        await admAudit(q, me, 'applicant.delete', id, null, { no: row.no, name: `${row.last_name} ${row.first_name}`.trim(), season: row.season });
      });
      return { ok: true };
    },

    // ===== "החלטה מוצעת לפי הדרגה" =====
    'GET /api/admissions/rules': async ({ me }) => {
      needAdm(me, 'view');
      return { rules: await rulesNow(), defaults: DEFAULT_RULES, grades: GRADES };
    },
    'POST /api/admissions/rules': async ({ me, body }) => {
      needAdm(me, 'manage');
      const rules = cleanRules(body?.rules);
      const before = await rulesNow();
      await db.tx(async q => {
        await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [RULES_KEY, JSON.stringify(rules)]);
        await audit(q, { userId: me.id, action: 'admissions.rules', entity: 'settings', entityId: RULES_KEY, before, after: rules });
      });
      return { rules };
    },
    // מה הכללים מציעים לכל מועמד שנבחר (בלי לשנות דבר): לטבלת האישור
    'POST /api/admissions/rules/preview': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const rules = await rulesNow();
      const rows = (await db.query('SELECT * FROM adm_applicants WHERE id = ANY($1)', [ids])).rows.map(applicantOut);
      const byId = new Map(rows.map(a => [a.id, a]));
      return { rules, items: ids.map(id => {
        const a = byId.get(id);
        if (!a) return { id, skip: 'המועמד לא נמצא' };
        const suggestion = suggestionFor(rules, a);
        const has = suggestion?.condition && (a.conditions ?? []).some(c => c.kind === suggestion.condition.kind && c.status === 'open');
        return { id, no: a.no, name: applicantName(a), yeshiva: a.yeshiva, grade: a.grade, decision: a.decision, suggestion,
          conditionExists: !!has, skip: !a.grade ? 'עוד לא דורג' : !suggestion ? 'אין הצעה לדרגה הזו' : a.decision ? `כבר יש החלטה: ${decisionLabel(a.decision)}` : null };
      }) };
    },
    // מחיל את ההצעה על המועמדים שהמנהל אישר. מועמד שכבר יש לו החלטה נשאר כמו שהוא, אלא אם נשלח overwrite.
    'POST /api/admissions/rules/apply': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idsOf(body);
      const rules = await rulesNow();
      const overwrite = body.overwrite === true;
      return forEach(ids, me, async (q, a) => {
        const s = suggestionFor(rules, a);
        if (!a.grade) throw fail(409, 'עוד לא דורג');
        if (!s) throw fail(409, 'אין הצעה לדרגה הזו');
        if (a.decision && !overwrite) throw fail(409, `כבר יש החלטה: ${decisionLabel(a.decision)}`);
        const emits = [];
        await setDecision(q, a, s.decision, `לפי הדרגה ${a.grade}`, me, emits);
        let conditionId = null;
        if (s.condition && !(a.conditions ?? []).some(c => c.kind === s.condition.kind && c.status === 'open')) conditionId = (await addCondition(q, a, s.condition, me, emits)).id;
        return { emits, decision: s.decision, ...(conditionId ? { conditionId } : {}) };
      });
    },

    // ===== סיכומים =====
    'GET /api/admissions/stats': async ({ me, url }) => {
      needAdm(me, 'view');
      const settings = await admSettings(db);
      const f = parseFilter(url, settings);
      const at = now().getTime();
      const all = await loadSeason(f.season);
      const count = test => all.filter(test).length;
      const byStage = Object.fromEntries(STAGE_KEYS.map(k => [k, count(({ a }) => a.stage === k)]));
      const byGrade = Object.fromEntries([...GRADES, 'none'].map(g => [g, count(({ a }) => (a.grade ?? 'none') === g)]));
      const yeshivot = new Map();
      for (const { a } of all) {
        const key = yeshivaKey(a.yeshiva) || '';
        const y = yeshivot.get(key) ?? { key, label: a.yeshiva || 'לא צוינה ישיבה', total: 0, graded: 0, accepted: 0, approved: 0 };
        y.total++; if (a.grade) y.graded++; if (isAccepted(a)) y.accepted++; if (a.approvedAt) y.approved++;
        yeshivot.set(key, y);
      }
      const waits = all.filter(({ a }) => a.waitingSince).map(({ a }) => (at - new Date(a.waitingSince).getTime()) / DAY);
      return {
        season: f.season, total: all.length, byStage, byGrade,
        funnel: [
          ['questionnaire', 'מילאו שאלון', ({ x }) => x.nq > 0], ['recommendation', 'יש המלצה', ({ x }) => x.nr > 0], ['graded', 'דורגו', ({ a }) => !!a.grade],
          ['decided', 'התקבלה החלטה', ({ a }) => !!a.decision], ['accepted', 'התקבלו (גם בתנאי)', ({ a }) => isAccepted(a)], ['arrived', 'הגיעו', ({ a }) => isAccepted(a) && !!a.arrivedAt],
          ['assembly', 'השתתפו באסיפה', ({ a }) => isAccepted(a) && !!a.assemblyAt], ['approved', 'מאושרים לשיבוץ', ({ a }) => isAccepted(a) && !!a.approvedAt], ['student', 'נפתחו כתלמידים', ({ a }) => !!a.studentId],
        ].map(([key, label, test]) => ({ key, label, count: count(test) })),
        byYeshiva: [...yeshivot.values()].sort((u, v) => v.total - u.total),
        decisions: Object.fromEntries([...DECISION_KEYS, 'none'].map(d => [d, count(({ a }) => (a.decision ?? 'none') === d)])),
        waiting: { count: waits.length, averageDays: waits.length ? Math.round(waits.reduce((u, v) => u + v, 0) / waits.length * 10) / 10 : 0,
          longestDays: waits.length ? Math.round(Math.max(...waits) * 10) / 10 : 0, overSla: waits.filter(d => d >= settings.slaDays).length, slaDays: settings.slaDays },
        queues: queueCounts(all, settings, at),
      };
    },

    // שורות לייצוא (הלקוח בונה מהן xlsx). kind: office = למשרד הגשמי · union = לאיגוד · all = הכל. מקבל את אותם סינונים של הרשימה.
    'GET /api/admissions/export': async ({ me, url }) => {
      needAdm(me, 'manage');
      const kind = url?.searchParams.get('kind') || 'all';
      if (!['office', 'union', 'all'].includes(kind)) throw fail(400, 'סוג הייצוא לא מוכר');
      const settings = await admSettings(db);
      const f = parseFilter(url, settings);
      const at = now().getTime();
      const all = await loadSeason(f.season);
      let { rows } = applyFilter(all, f, { settings, me, at });
      if (kind === 'office') rows = rows.filter(({ a }) => isAccepted(a) && ['office', 'both'].includes(a.track));
      if (kind === 'union') rows = rows.filter(({ a }) => isAccepted(a) && ['union', 'both'].includes(a.track));
      const names = Object.fromEntries((await staffList()).map(u => [u.id, u.name]));
      const condText = a => (a.conditions ?? []).map(c => `${c.text || 'תנאי'}${c.status === 'done' ? ' (מולא)' : c.status === 'waived' ? ' (ויתרנו)' : ''}`).join('; ');
      const C = {
        no: ['מס׳ פנייה', a => a.no, 'number'], lastName: ['שם משפחה', a => a.lastName], firstName: ['שם פרטי', a => a.firstName], nickname: ['כינוי', a => a.nickname],
        birthDate: ['תאריך לידה', a => a.birthDate], phone: ['טלפון', a => (a.phone ? formatPhone(a.phone) : '')], email: ['מייל', a => a.email],
        fatherName: ['שם האב', a => a.fatherName], motherName: ['שם האם', a => a.motherName], fatherPhone: ['טלפון האב', a => (a.fatherPhone ? formatPhone(a.fatherPhone) : '')],
        motherPhone: ['טלפון האם', a => (a.motherPhone ? formatPhone(a.motherPhone) : '')], fatherEmail: ['מייל האב', a => a.fatherEmail], motherEmail: ['מייל האם', a => a.motherEmail],
        city: ['עיר', a => a.city], country: ['מדינה', a => a.country], yeshiva: ['ישיבה', a => a.yeshiva], stage: ['שלב', a => stageLabel(a.stage)], grade: ['דרגה', a => a.grade],
        gradeHint: ['הצעת דרגה', a => a.gradeHint], decision: ['החלטה', a => decisionLabel(a.decision)], decidedAt: ['תאריך קבלה', a => hebDay(a.decidedAt)],
        conditions: ['תנאים', condText], openConditions: ['תנאים פתוחים', a => openConditions(a).map(c => c.text || 'תנאי').join('; ')], track: ['מסלול', a => (a.track ? trackLabel(a.track) : '')],
        officeAccepted: ['סומן במשרד', a => hebDay(a.officeAcceptedAt)], unionReported: ['דווח לאיגוד', a => hebDay(a.unionReportedAt)],
        arrived: ['הגיע', a => hebDay(a.arrivedAt)], assembly: ['אסיפת היכרות', a => hebDay(a.assemblyAt)],
        approved: ['מאושר לשיבוץ', a => (a.approvedAt ? 'כן' : '')], approvedAt: ['תאריך האישור לשיבוץ', a => hebDay(a.approvedAt)],
        missing: ['מה עוד צריך', a => a.missing.map(missingLabel).join(', ')], assignedTo: ['אחראי', a => names[a.assignedTo] ?? ''], tags: ['תגיות', a => (a.tags ?? []).join(', ')],
        studentId: ['מספר תלמיד', a => a.studentId], createdAt: ['נרשם בתאריך', a => hebDay(a.createdAt)], waiting: ['ממתין לתשובה מאז', a => hebDay(a.waitingSince)], note: ['הערה', a => a.note],
      };
      const SETS = {
        office: ['no', 'lastName', 'firstName', 'birthDate', 'phone', 'email', 'fatherName', 'fatherEmail', 'motherEmail', 'yeshiva', 'decision', 'decidedAt', 'openConditions', 'officeAccepted', 'approved', 'approvedAt'],
        union: ['no', 'lastName', 'firstName', 'yeshiva', 'phone', 'decision', 'decidedAt', 'openConditions', 'approved', 'approvedAt', 'unionReported'],
        all: Object.keys(C),
      };
      const keys = SETS[kind];
      return {
        kind, season: f.season, sheetName: kind === 'office' ? 'למשרד הגשמי' : kind === 'union' ? 'לאיגוד' : 'מועמדים',
        filename: `${kind === 'office' ? 'מועמדים למשרד הגשמי' : kind === 'union' ? 'מועמדים לאיגוד' : 'מועמדים'} ${hebDay(new Date(at))}`,
        columns: keys.map(k => ({ key: k, header: C[k][0], type: C[k][2] ?? 'text' })),
        rows: rows.map(({ a }) => ({ id: a.id, cells: keys.map(k => { const v = C[k][1](a); return v == null ? '' : v; }) })),
      };
    },
  };

  return {
    routes,
    /** טבלת התורים (לחלקים אחרים: למשל המחברים של ה־AI) */
    queues: QUEUES.map(q => ({ key: q.key, label: q.label, hint: q.hint })),
    /** ההחלטה שהכללים מציעים למועמד לפי הדרגה שלו */
    suggestion: async a => suggestionFor(await rulesNow(), a),
    staff: staffList,
  };
}
