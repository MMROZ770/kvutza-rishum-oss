// קבלת תלמידים: תכתובת עם המועמדים (מייל, SMS, וואטסאפ, שאלות מהאזור האישי), תבניות לפי שלב, שליחה לרבים, והמתנה לתשובה.
// החוזה: r12-adm-spec.md, חלק F. שאר החלקים קוראים לכאן דרך ctx.messages (onEvent, incoming, siteMessage, send, sendTo, start).
//
// העקרונות:
//   * מקום אחד ששולח (send): כל הודעה נרשמת ב־adm_messages כ"בשליחה", ורק אחרי שהספק אישר היא "נשלחה". כישלון נרשם עם הסיבה ולעולם לא מסומן כנשלח.
//   * שום דבר לא נשלח פעמיים: לכל שליחה מזהה (batchId), ובקשה שחוזרת עם אותו מזהה לא שולחת שוב את מה שכבר נרשם.
//   * שולחים רק לכתובת שרשומה בתיק של המועמד.
//   * "ממתין לתשובה שלנו": הודעה נכנסת שלא טופלה (handled_at ריק). תשובה אישית או "לא דורש תשובה" מסמנות אותה כמטופלת.
//     הודעה לרבים והודעה אוטומטית לא מסירות את הסימון, כדי ששאלה של מועמד לא תיעלם בגלל הודעה כללית.
//   * המזהה החיצוני (external_ref) הוא "<מזהה אצל הספק>#<מזהה המועמד>": הודעה ממספר או ממייל שמשותף לאחים נשמרת פעם אחת לכל אחד מהם.
import { recordFault } from './faults.mjs';
import { getSetting, loadPrincipal } from './store.mjs';
import { sha256 } from './security.mjs';
import { intlPhone, validEmail } from './phones.mjs';
import { fail, needAdm, admCan, admSettings, seasonTitle, normEmail, phoneTail, applicantOut, logEvent, admAudit } from './adm-core.mjs';
import { openRequests, openConditions, decisionLabel, applicantName, CONDITION_KINDS, STAGE_KEYS, GRADES, DECISIONS } from '../public/adm-shared.mjs';

export const CHANNELS = ['email', 'sms', 'whatsapp'];
export const CHANNEL_LABEL = { email: 'מייל', sms: 'SMS', whatsapp: 'וואטסאפ', site: 'האזור האישי', note: 'הערה פנימית' };
/** אל מי: reach = התלמיד, ואם אין לו כתובת מתאימה: ההורים */
export const AUDIENCES = [
  { key: 'reach', label: 'התלמיד, ואם אין לו כתובת: ההורים' },
  { key: 'student', label: 'התלמיד בלבד' },
  { key: 'parents', label: 'ההורים' },
  { key: 'all', label: 'התלמיד וההורים' },
  { key: 'verified', label: 'רק פרטי קשר שאומתו בקוד' },
];
const WHO_LABEL = { student: 'התלמיד', father: 'האב', mother: 'האם', other: 'פרט קשר נוסף בתיק' };
const CONFIG_KEY = 'admissions_messages';
const SLA_KEY = 'admissions_messages_sla';
const SWEEP_KEY = 'admissions_messages_sweep';
const DEFAULT_CONFIG = { waTemplate: null, mailAccount: 'hanhala', slaUsers: [], seeded: false };
const SYNC_MAX = 5;                 // עד כמה הודעות נשלחות בתוך הבקשה עצמה; מעל זה השליחה ממשיכה ברקע והמסך עוקב
const MAX_BODY = 5000;
const MAX_IDS = 500;
const DAY = 86_400_000;
const WA_WINDOW = 24 * 3_600_000;

// ===== שדות למיזוג =====
// כותבים אותם בסוגריים מסולסלים, בעברית, כמו בהודעות לתלמידים: {שם פרטי}. שדה מסוג "רשימה" שעומד לבדו בשורה נפרש לשורות.
export const FIELDS = [
  { token: '{שם פרטי}', label: 'שם פרטי' },
  { token: '{שם משפחה}', label: 'שם משפחה' },
  { token: '{שם מלא}', label: 'שם מלא' },
  { token: '{מספר פנייה}', label: 'מספר פנייה' },
  { token: '{ישיבה}', label: 'הישיבה שלו' },
  { token: '{מה חסר}', label: 'מה חסר בתיק', list: true },
  { token: '{בקשות השלמה}', label: 'ההשלמות שביקשנו', list: true },
  { token: '{תנאים}', label: 'תנאי הקבלה הפתוחים', list: true },
  { token: '{החלטה}', label: 'ההחלטה' },
  { token: '{מחזור}', label: 'שם המחזור' },
  { token: '{קישור לאזור האישי}', label: 'קישור לאזור האישי' },
];
const FIELD_NAMES = new Set(FIELDS.map(f => f.token.slice(1, -1)));
const ALIAS = { שם: 'שם מלא', 'מספר פניה': 'מספר פנייה', 'קישור': 'קישור לאזור האישי', 'קישור לאזור אישי': 'קישור לאזור האישי', חסר: 'מה חסר', השלמות: 'בקשות השלמה' };
const TOKEN = /\{([^{}\n]{1,40})\}/g;
const HOLE = /\[[^[\]\n]{2,60}\]/;       // מקום למילוי שנשאר בתבנית: [יום, שעה ומקום]
/** מה חסר, בלשון שפונה למועמד (מה שבאחריות הצוות, כמו סריקת טופס ההיכרות, לא מופיע) */
const APPLICANT_MISSING = {
  questionnaire: 'טופס הרישום (שאלון התלמיד)', recommendation: 'המלצה מראש הישיבה', contact: 'אימות של הטלפון או המייל', photo: 'תמונה',
  answers: 'תשובות לשאלות חובה בטופס', request: 'ההשלמה שביקשנו', office: 'רישום באתר המשרד הגשמי', conditions: 'מילוי תנאי הקבלה',
};
const fieldName = raw => { const n = String(raw).trim().replace(/\s+/g, ' '); return ALIAS[n] ?? n; };
const tidy = line => line.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;:!?])/g, '$1').replace(/\(\s*\)/g, '').replace(/^[ \t]+|[ \t]+$/g, '').replace(/^[,;]\s*/, '');

/** שדות שנכתבו בהודעה ואינם מוכרים (למשל {שם האב}), כדי שאף מועמד לא יקבל סוגריים מסולסלים */
export function unknownFields(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(TOKEN)) { if (/[א-ת]/.test(m[1]) && !FIELD_NAMES.has(fieldName(m[1]))) out.add(m[0]); }
  return [...out];
}

/**
 * מיזוג השדות בטקסט. שדה ריק לא משאיר חור: רווח לפני פסיק נמחק ("שלום ," ← "שלום,"), שורה שנשארה ריקה נמחקת,
 * ושורה שבנויה על רשימה ריקה נמחקת יחד עם הכותרת שמעליה ("עדיין חסר בתיק:").
 * @param {string} source @param {Record<string, string | string[]>} values שם שדה (בלי סוגריים) ← ערך
 * @param {{ flat?: boolean }} options flat: טקסט בשורה אחת (נושא של מייל)
 * @returns {{ text: string, empty: string[] }} empty: השדות שהיו ריקים אצל המועמד הזה
 */
export function mergeText(source, values, { flat = false } = {}) {
  const empty = new Set();
  const out = [];
  for (const line of String(source ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.includes('{')) { out.push(line); continue; }
    const alone = /^\s*\{[^{}\n]+\}\s*[.,;:]?\s*$/.test(line);
    let drop = false;
    let had = false;
    let next = line.replace(TOKEN, (whole, raw) => {
      const name = fieldName(raw);
      if (!FIELD_NAMES.has(name)) return whole;
      had = true;
      const v = values[name];
      if (Array.isArray(v)) {
        if (!v.length) { empty.add(name); drop = true; return ''; }
        return alone && !flat ? v.map(x => `• ${x}`).join('\n') : v.join(', ');
      }
      const s = String(v ?? '').trim();
      if (!s) empty.add(name);
      return s;
    });
    if (drop) { while (out.length && /[:：]\s*$/.test(out.at(-1))) out.pop(); continue; }
    if (had) { next = next.split('\n').map(tidy).join('\n'); if (!next.trim()) continue; }
    out.push(next);
  }
  let text = out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
  if (flat) text = text.replace(/\s*\n+\s*/g, ' ').trim();
  return { text, empty: [...empty] };
}

/** מספר חלקי SMS: בעברית 70 תווים בהודעה אחת ו־67 בכל חלק של הודעה מחולקת (באותיות לטיניות בלבד: 160 ו־153) */
export function smsSegments(text) {
  const s = String(text ?? '');
  const [one, part] = /[^\x00-\x7f]/.test(s) ? [70, 67] : [160, 153];
  return s.length <= one ? 1 : Math.ceil(s.length / part);
}
/** משתנה בתבנית וואטסאפ: בלי ירידות שורה, בלי טאבים ובלי יותר מ־4 רווחים ברצף (כלל של Meta) */
const flatVar = (s, max = 900) => String(s ?? '').replace(/\s*\n+\s*/g, ' · ').replace(/\t/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, max);

// ===== תבניות ברירת המחדל (אפשר לערוך, לכבות ולמחוק במסך התבניות) =====
// trigger: השלב שבו התבנית מוצעת. תבנית עם auto נשלחת לבד כשהאירוע קורה, פעם אחת למועמד.
export const TRIGGERS = [
  { key: '', label: 'כללית (בלי שלב)', auto: false },
  { key: 'submitted', label: 'התקבל טופס הרישום', auto: true },
  { key: 'recommendation', label: 'התקבלה ההמלצה', auto: true },
  { key: 'no-recommendation', label: 'חסרה המלצה', auto: false },
  { key: 'request', label: 'ביקשנו השלמה', auto: true },
  { key: 'accepted', label: 'התקבל', auto: true },
  { key: 'conditional', label: 'התקבל בתנאי', auto: true },
  { key: 'waitlist', label: 'בהמתנה', auto: true },
  { key: 'rejected', label: 'לא התקבל', auto: true },
  { key: 'arrival', label: 'לפני ההגעה', auto: false },
  { key: 'assembly', label: 'אסיפת ההיכרות', auto: false },
  { key: 'approved', label: 'מאושר לשיבוץ', auto: true },
];
const SIGN = 'בברכה,\nהנהלת הישיבה';
export const DEFAULT_TEMPLATES = [
  { id: 'tpl-submitted', title: 'הטופס התקבל', trigger: 'submitted', channels: ['email', 'whatsapp', 'sms'], subject: 'טופס הרישום שלך התקבל',
    body: `{שם פרטי} שלום וברכה,\n\nטופס הרישום שלך ל{מחזור} התקבל אצלנו. מספר הפנייה שלך: {מספר פנייה}.\n\nעדיין חסר בתיק:\n{מה חסר}\n\nאפשר לראות מה התקבל ולהשלים את החסר באזור האישי:\n{קישור לאזור האישי}\n\n${SIGN}` },
  { id: 'tpl-rec-received', title: 'ההמלצה התקבלה', trigger: 'recommendation', channels: ['email', 'whatsapp', 'sms'], subject: 'ההמלצה מהישיבה שלך התקבלה',
    body: `{שם פרטי} שלום וברכה,\n\nההמלצה מהישיבה שלך התקבלה אצלנו. הבקשה שלך עוברת כעת לעיון ההנהלה, ותשובה תישלח אליך בהמשך.\n\n${SIGN}` },
  { id: 'tpl-no-recommendation', title: 'חסרה המלצה', trigger: 'no-recommendation', channels: ['email', 'whatsapp', 'sms'], subject: 'חסרה המלצה מראש הישיבה',
    body: `{שם פרטי} שלום וברכה,\n\nטופס הרישום שלך התקבל, אך עדיין לא הגיעה אלינו המלצה מראש הישיבה שלך. בלי ההמלצה אי אפשר להמשיך בטיפול בבקשה.\n\nנבקש לפנות להנהלת הישיבה שבה אתה לומד, ולבקש שימלאו את טופס ההמלצה בהקדם.\n\n${SIGN}` },
  { id: 'tpl-request', title: 'ביקשנו השלמה', trigger: 'request', channels: ['email', 'whatsapp', 'sms'], subject: 'נדרשת השלמה לטופס הרישום',
    body: `{שם פרטי} שלום וברכה,\n\nכדי להמשיך בטיפול בבקשה שלך נבקש להשלים:\n{בקשות השלמה}\n\nאת ההשלמה ממלאים באזור האישי:\n{קישור לאזור האישי}\n\nתודה,\nהנהלת הישיבה` },
  { id: 'tpl-accepted', title: 'התקבלת', trigger: 'accepted', channels: ['email', 'whatsapp'], subject: 'התקבלת ל{מחזור}',
    body: `{שם פרטי} שלום וברכה,\n\nשמחים להודיע שהתקבלת ל{מחזור}.\n\nהשלב הבא הוא הרישום ללינה ולתשלום, מול המשרד הגשמי או מול איגוד תלמידי הקבוצה.\nאחרי ההגעה תתקיים אסיפת היכרות לתלמידים החדשים. ההשתתפות בה היא תנאי לאישור השיבוץ.\n\nהמצב המעודכן של התיק שלך נמצא באזור האישי:\n{קישור לאזור האישי}\n\nבברכת הצלחה רבה,\nהנהלת הישיבה` },
  { id: 'tpl-conditional', title: 'התקבלת בתנאי', trigger: 'conditional', channels: ['email', 'whatsapp'], subject: 'החלטת ההנהלה על הבקשה שלך',
    body: `{שם פרטי} שלום וברכה,\n\nהנהלת הישיבה החליטה לקבל אותך ל{מחזור}, בכפוף לתנאים האלה:\n{תנאים}\n\nהאישור לשיבוץ יינתן אחרי שהתנאים ימולאו. לשאלות אפשר לכתוב לנו באזור האישי:\n{קישור לאזור האישי}\n\n${SIGN}` },
  { id: 'tpl-waitlist', title: 'הבקשה בהמתנה', trigger: 'waitlist', channels: ['email', 'whatsapp'], subject: 'הבקשה שלך בעיון',
    body: `{שם פרטי} שלום וברכה,\n\nהבקשה שלך ל{מחזור} נמצאת עדיין בעיון, וההחלטה תתקבל בהמשך. נעדכן אותך מיד כשתהיה תשובה.\n\n${SIGN}` },
  { id: 'tpl-rejected', title: 'לא התקבל (בעדינות)', trigger: 'rejected', channels: ['email'], subject: 'תשובת ההנהלה לבקשה שלך',
    body: `{שם פרטי} שלום וברכה,\n\nתודה על פנייתך ועל הרצון ללמוד אצלנו. אחרי עיון בבקשה, לצערנו לא נוכל לקבל אותך ל{מחזור}.\n\nאנו מאחלים לך הצלחה רבה בלימוד התורה ובעבודת ה׳, בכל מקום שבו תלמד.\n\n${SIGN}` },
  { id: 'tpl-arrival', title: 'תזכורת לפני ההגעה', trigger: 'arrival', channels: ['email', 'whatsapp', 'sms'], subject: 'לקראת ההגעה ל{מחזור}',
    body: `{שם פרטי} שלום וברכה,\n\nלקראת ההגעה ל{מחזור}, נא לוודא שהרישום ללינה ולתשלום הושלם ושלא נשאר דבר פתוח בתיק שלך.\n\nעדיין חסר בתיק:\n{מה חסר}\n\nהמצב המעודכן נמצא באזור האישי:\n{קישור לאזור האישי}\n\nנסיעה טובה והצלחה רבה,\nהנהלת הישיבה` },
  { id: 'tpl-assembly', title: 'הזמנה לאסיפת ההיכרות', trigger: 'assembly', channels: ['email', 'whatsapp', 'sms'], subject: 'אסיפת ההיכרות לתלמידים החדשים',
    body: `{שם פרטי} שלום וברכה,\n\nאסיפת ההיכרות לתלמידים החדשים תתקיים ב[יום, שעה ומקום].\nההשתתפות באסיפה ומילוי טופס ההיכרות הם תנאי לאישור השיבוץ.\n\n${SIGN}` },
  { id: 'tpl-approved', title: 'מאושר לשיבוץ', trigger: 'approved', channels: ['email', 'whatsapp', 'sms'], subject: 'אושרת לשיבוץ',
    body: `{שם פרטי} שלום וברכה,\n\nהתיק שלך הושלם, ואתה מאושר לשיבוץ ב{מחזור}. השיבוץ עצמו נעשה על ידי המשרד הגשמי או איגוד תלמידי הקבוצה.\n\nבהצלחה רבה,\nהנהלת הישיבה` },
];
/** אירוע של המודול ← השלב של התבנית */
function triggerOf(kind, data = {}) {
  if (kind === 'submission.received') return data.formKind === 'applicant' ? 'submitted' : data.formKind === 'recommendation' ? 'recommendation' : null;
  if (kind === 'decision.set') return ['accepted', 'conditional', 'waitlist', 'rejected'].includes(data.decision) ? data.decision : null;
  if (kind === 'request.added') return 'request';
  if (kind === 'placement.approved') return 'approved';
  return null;
}

// ===== מספרי טלפון: מה אפשר לשלוח לאן =====
const israeliMobile = p => /^\+9725\d{8}$/.test(p);
const israeliLandline = p => /^\+972[2-489]\d{7}$/.test(p);
const usNumber = p => /^\+1[2-9]\d{9}$/.test(p);

/** כל פרטי הקשר שבתיק של מועמד, בלי כפילויות. roles: של מי הכתובת (אותה כתובת יכולה להיות גם של התלמיד וגם של האב). */
export function contactsOf(a, verified = null) {
  const out = [];
  const add = (kind, raw, who) => {
    const value = kind === 'email' ? normEmail(raw) : intlPhone(raw);
    if (!value || (kind === 'email' && !validEmail(value))) return;
    const key = kind === 'email' ? value : phoneTail(value);
    const hit = out.find(c => c.kind === kind && c.key === key);
    if (hit) { if (!hit.roles.includes(who)) hit.roles.push(who); return; }
    out.push({ kind, value, key, roles: [who], verified: !!(kind === 'email' ? verified?.emails.has(key) : verified?.phones.has(key)) });
  };
  add('email', a.email, 'student'); add('email', a.fatherEmail, 'father'); add('email', a.motherEmail, 'mother');
  for (const e of a.emails ?? []) add('email', e, 'other');
  add('phone', a.phone, 'student'); add('phone', a.assemblyPhone, 'student'); add('phone', a.fatherPhone, 'father'); add('phone', a.motherPhone, 'mother');
  for (const p of a.phones ?? []) add('phone', p, 'other');
  return out;
}
const whoOf = (c, prefer = null) => (prefer && c.roles.includes(prefer) ? prefer : c.roles.find(r => r !== 'other') ?? 'other');

const brief = a => ({ id: a.id, no: a.no, name: applicantName(a), firstName: a.firstName ?? '', lastName: a.lastName ?? '', yeshiva: a.yeshiva ?? null, stage: a.stage, stageManual: !!a.stageManual,
  waitingSince: a.waitingSince ?? null, assignedTo: a.assignedTo ?? null, photoFile: a.photoFile ?? null, studentId: a.studentId ?? null });
const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[‎‏‪-‮]/g, '').trim().slice(0, max);
const uniq = list => [...new Set(list.filter(Boolean))];
const refOf = (id, applicantId) => `${id}#${applicantId}`;
const refId = ref => String(ref ?? '').split('#')[0];
const isAnswer = batchId => batchId == null || String(batchId).startsWith('a:');

export function admMessages(ctx) {
  const { db } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());
  const background = new Set();          // שליחות לרבים שעוד רצות (כדי שלא ייאספו לפני שסיימו)

  // ===== הגדרות של החלק הזה (מפתח נפרד בטבלת settings) =====
  async function config() {
    const v = await getSetting(db, CONFIG_KEY, {});
    return { ...DEFAULT_CONFIG, ...(v && typeof v === 'object' ? v : {}) };
  }
  const putSetting = (q, key, value) => q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
  async function saveConfig(patch) { const next = { ...(await config()), ...patch }; await putSetting(db, CONFIG_KEY, next); return next; }

  // ===== הערוצים =====
  /** SMS למספר ישראלי: רק כשהספק הישראלי מוגדר. בהדגמה הכל מדומה, ולכן זמין (אלא אם נקבע במפורש שלא). */
  const smsIsrael = () => (ctx.transports?.smsIsrael != null ? !!ctx.transports.smsIsrael : !!ctx.demo);
  function smsState(phone) {
    if (!ctx.transports?.sms) return { ok: false, reason: 'שליחת SMS לא הוגדרה בשרת' };
    if (usNumber(phone)) return { ok: true, oneWay: false };
    if (israeliMobile(phone)) return smsIsrael() ? { ok: true, oneWay: true } : { ok: false, reason: 'שליחת SMS למספר ישראלי לא הוגדרה בשרת' };
    if (phone.startsWith('+972')) return { ok: false, reason: 'מספר קווי: אי אפשר לשלוח אליו SMS' };
    return { ok: false, reason: 'SMS נשלח רק למספרים בארה״ב ובישראל' };
  }
  let tplCache = { at: 0, client: null, list: [] };
  async function waTemplates(client) {
    if (!client) return [];
    if (tplCache.client === client && Date.now() - tplCache.at < 60_000) return tplCache.list;
    let list = [];
    try { list = await client.templates(); } catch (error) { console.error('admissions: whatsapp templates', error.message); }
    tplCache = { at: Date.now(), client, list: Array.isArray(list) ? list : [] };
    return tplCache.list;
  }
  /** התבנית המאושרת שעוטפת הודעה חופשית מחוץ לחלון 24 השעות: משתנה אחד (הטקסט) או שניים (שם, טקסט) */
  async function approvedTemplate(client, chosen) {
    if (!client || !chosen?.name) return null;
    const t = (await waTemplates(client)).find(x => x.name === chosen.name && (x.language ?? 'he') === (chosen.language ?? 'he'));
    return t && [1, 2].includes(Number(t.params)) ? { name: t.name, language: t.language ?? 'he', body: t.body ?? '', params: Number(t.params) } : null;
  }
  function waState(phone, env) {
    if (!env.client) return { ok: false, reason: 'וואטסאפ לא מחובר' };
    if (israeliLandline(phone)) return { ok: false, reason: 'מספר קווי: אין בו וואטסאפ' };
    if (env.optouts.has(phone)) return { ok: false, reason: 'ביקש להפסיק לקבל הודעות בוואטסאפ' };
    if (env.absent.has(phone)) return { ok: false, reason: 'המספר לא רשום בוואטסאפ' };
    const open = env.at - (env.windows.get(phone) ?? 0) < WA_WINDOW;
    if (open) return { ok: true, via: 'text', open: true };
    if (env.waTpl) return { ok: true, via: 'template', open: false };
    return { ok: false, open: false, reason: 'הוא לא כתב לנו בוואטסאפ ב־24 השעות האחרונות, ולא נבחרה תבנית מאושרת לפתיחת שיחה' };
  }
  let boxCache = { at: 0, value: null };
  /** התיבה שממנה יוצאים המיילים (כדי שתשובות ייכנסו לאותו שרשור), או null כשהיא לא מחוברת: אז השליחה עוברת ב־transports.email */
  async function mailbox(cfg = null) {
    if (!ctx.mail?.accounts || !ctx.mail?.send) return null;
    if (Date.now() - boxCache.at < 60_000) return boxCache.value;
    let value = null;
    try {
      const want = (cfg ?? await config()).mailAccount || 'hanhala';
      const hit = (await ctx.mail.accounts()).find(a => a.key === want && a.connected);
      value = hit ? { key: hit.key, address: hit.address ?? null } : null;
    } catch (error) { console.error('admissions: mail accounts', error.message); }
    boxCache = { at: Date.now(), value };
    return value;
  }
  async function mailAccounts() {
    if (!ctx.mail?.accounts || !ctx.mail?.listThreads) return [];
    try { return (await ctx.mail.accounts()).filter(a => a.connected).map(a => a.key); } catch { return []; }
  }

  async function verifiedOf(ids) {
    const map = new Map(ids.map(id => [id, { phones: new Set(), emails: new Set() }]));
    if (!ids.length) return map;
    const rows = (await db.query("SELECT applicant_id, contacts FROM adm_submissions WHERE applicant_id = ANY($1) AND status <> 'withdrawn'", [ids])).rows;
    for (const r of rows) for (const c of r.contacts ?? []) {
      if (!c?.verifiedAt || !c.value) continue;
      const v = map.get(r.applicant_id);
      if (c.kind === 'email') v.emails.add(normEmail(c.value)); else v.phones.add(phoneTail(c.value));
    }
    return map;
  }

  /** כל מה שצריך כדי לקבוע לאן הודעה תלך: נטען פעם אחת לכל בקשה */
  async function loadEnv(applicants) {
    const settings = await admSettings(db);
    const cfg = await config();
    const verified = await verifiedOf(applicants.map(a => a.id));
    const phones = uniq(applicants.flatMap(a => contactsOf(a).filter(c => c.kind === 'phone').map(c => c.value)));
    const client = ctx.whatsapp?.() ?? null;
    const windows = new Map(); const optouts = new Set(); const absent = new Set();
    if (phones.length && client) {
      for (const r of (await db.query("SELECT phone, max(at) AS at FROM wa_messages WHERE phone = ANY($1) AND direction = 'in' GROUP BY phone", [phones])).rows) windows.set(r.phone, new Date(r.at).getTime());
      for (const r of (await db.query('SELECT phone FROM wa_optouts WHERE phone = ANY($1)', [phones])).rows) optouts.add(r.phone);
      for (const r of (await db.query('SELECT phone FROM wa_presence WHERE phone = ANY($1) AND on_whatsapp = false', [phones])).rows) absent.add(r.phone);
    }
    return { settings, cfg, verified, client, windows, optouts, absent, waTpl: await approvedTemplate(client, cfg.waTemplate), base: ctx.publicBase(), box: await mailbox(cfg), at: now().getTime() };
  }

  function fieldValues(a, env) {
    return {
      'שם פרטי': a.firstName ?? '', 'שם משפחה': a.lastName ?? '', 'שם מלא': `${a.firstName ?? ''} ${a.lastName ?? ''}`.trim(),
      'מספר פנייה': a.no != null ? String(a.no) : '', 'ישיבה': a.yeshiva ?? '',
      'מה חסר': (a.missing ?? []).map(k => APPLICANT_MISSING[k]).filter(Boolean),
      'בקשות השלמה': openRequests(a).map(r => String(r.text ?? '').trim()).filter(Boolean),
      'תנאים': openConditions(a).map(c => String(c.text ?? '').trim() || CONDITION_KINDS.find(k => k.key === c.kind)?.label).filter(Boolean),
      'החלטה': decisionLabel(a.decision) ?? '', 'מחזור': seasonTitle(env.settings, a.season) ?? '', 'קישור לאזור האישי': `${env.base}/sheli`,
    };
  }

  // ===== התוכנית: לאן ההודעה תלך אצל מועמד אחד. התצוגה המקדימה והשליחה משתמשות באותה פונקציה. =====
  /**
   * @param a מועמד (camelCase) · channel: auto | email | sms | whatsapp · to: reach | student | parents | all | verified
   * @param options address: כתובת מסוימת מהתיק (במקום "אל מי") · allow: הערוצים שהתבנית מתאימה להם (רק ב־auto)
   * @returns {{ deliveries: { channel, address, who, via?, oneWay?, verified }[], skipped: string | null, notes: string[] }}
   */
  function plan(a, { channel = 'auto', to = 'reach', address = null, allow = null }, env) {
    if (a.mergedInto) return { deliveries: [], skipped: 'התיק מוזג לתיק אחר', notes: [] };
    const contacts = contactsOf(a, env.verified.get(a.id));
    const notes = [];
    const deliveries = [];
    const allowed = ch => !allow?.length || allow.includes(ch);
    const used = new Set();
    const push = (c, ch, extra = {}, prefer = null) => {
      if (used.has(`${c.kind}:${c.key}`)) return true;
      used.add(`${c.kind}:${c.key}`);
      deliveries.push({ channel: ch, address: c.value, who: whoOf(c, prefer), verified: c.verified, ...extra });
      return true;
    };
    const label = c => `${WHO_LABEL[whoOf(c)]} (${c.value})`;
    /** ניסיון לשלוח לפרט קשר בערוץ מסוים. מחזיר true אם נוסף משלוח. */
    const attempt = (c, ch, prefer = null) => {
      if (ch === 'email') return c.kind === 'email' && push(c, 'email', {}, prefer);
      if (c.kind !== 'phone') return false;
      const st = ch === 'sms' ? smsState(c.value) : waState(c.value, env);
      if (!st.ok) { notes.push(`${label(c)}: ${st.reason}`); return false; }
      return push(c, ch, ch === 'sms' ? { oneWay: !!st.oneWay } : { via: st.via }, prefer);
    };
    /** הערוץ הטוב ביותר לקבוצת פרטי קשר של אדם אחד: איפה שכתב לנו עכשיו ← מייל מאומת ← טלפון מאומת ← מייל ← טלפון */
    const best = (list, prefer = null) => {
      const phones = list.filter(c => c.kind === 'phone');
      const emails = list.filter(c => c.kind === 'email');
      if (allowed('whatsapp')) for (const c of phones) { const st = waState(c.value, env); if (st.ok && st.via === 'text') return push(c, 'whatsapp', { via: 'text' }, prefer); }
      const byPhone = c => (allowed('sms') && smsState(c.value).ok && attempt(c, 'sms', prefer)) || (allowed('whatsapp') && waState(c.value, env).ok && attempt(c, 'whatsapp', prefer));
      for (const verifiedOnly of [true, false]) {
        if (allowed('email')) for (const c of emails) if (c.verified === verifiedOnly && push(c, 'email', {}, prefer)) return true;
        for (const c of phones) if (c.verified === verifiedOnly && byPhone(c)) return true;
      }
      for (const c of phones) {
        const reasons = [allowed('sms') ? smsState(c.value).reason : null, allowed('whatsapp') ? waState(c.value, env).reason : null].filter(Boolean);
        if (reasons.length) notes.push(`${label(c)}: ${reasons.join(' · ')}`);
      }
      return false;
    };

    if (address) {
      const kind = String(address).includes('@') ? 'email' : 'phone';
      const key = kind === 'email' ? normEmail(address) : phoneTail(intlPhone(address) ?? address);
      const c = contacts.find(x => x.kind === kind && x.key === key);
      if (!c) return { deliveries: [], skipped: 'הכתובת הזאת לא רשומה בתיק של המועמד', notes };
      if (channel === 'auto') best([c]); else if ((channel === 'email') !== (kind === 'email')) return { deliveries: [], skipped: kind === 'email' ? 'זו כתובת מייל, ולא מספר טלפון' : 'זה מספר טלפון, ולא כתובת מייל', notes };
      else attempt(c, channel);
      return { deliveries, skipped: deliveries.length ? null : notes[0]?.split(': ').slice(1).join(': ') || 'אי אפשר לשלוח לכתובת הזאת', notes };
    }

    const of = role => contacts.filter(c => c.roles.includes(role));
    const groups = to === 'verified' ? [[null, contacts.filter(c => c.verified)]]
      : to === 'student' || to === 'reach' ? [['student', of('student')]]
        : to === 'parents' ? [['father', of('father')], ['mother', of('mother')]]
          : [['student', of('student')], ['father', of('father')], ['mother', of('mother')]];
    const run = list => {
      for (const [role, people] of list) {
        // לכל אדם הודעה אחת: הכתובת הראשונה שלו שאפשר לשלוח אליה בערוץ הזה
        if (channel === 'auto') best(people, role);
        else for (const c of people) { if (attempt(c, channel, role)) break; }
      }
    };
    run(groups);
    if (!deliveries.length && to === 'reach') run([['father', of('father')], ['mother', of('mother')]]);
    if (deliveries.length) return { deliveries, skipped: null, notes };

    const wanted = channel === 'email' ? 'email' : channel === 'auto' ? null : 'phone';
    const pool = (to === 'verified' ? contacts.filter(c => c.verified) : to === 'student' ? of('student') : to === 'parents' ? [...of('father'), ...of('mother')] : contacts.filter(c => !c.roles.every(r => r === 'other')))
      .filter(c => !wanted || c.kind === wanted);
    let skipped;
    if (!pool.length) {
      const whose = to === 'student' ? 'לתלמיד ' : to === 'parents' ? 'להורים ' : '';
      skipped = to === 'verified' ? (contacts.some(c => c.verified) ? 'אין פרט קשר מאומת שמתאים לערוץ הזה' : 'אין בתיק פרטי קשר שאומתו בקוד')
        : wanted === 'email' ? `${whose}אין כתובת מייל בתיק` : wanted === 'phone' ? `${whose}אין מספר טלפון בתיק` : `${whose}אין בתיק כתובת מייל או טלפון`;
    } else if (allow?.length && channel === 'auto' && !pool.some(c => (c.kind === 'email' ? allow.includes('email') : allow.includes('sms') || allow.includes('whatsapp')))) {
      skipped = `התבנית מתאימה רק ל${allow.map(ch => CHANNEL_LABEL[ch]).join(' ול')}, ואין לו כתובת כזאת`;
    } else skipped = notes[0]?.split(': ').slice(1).join(': ') || 'אין כתובת שאפשר לשלוח אליה';
    return { deliveries, skipped, notes };
  }

  /** בעיות בנוסח עצמו (לא תלויות במועמד): מוצגות בתצוגה המקדימה, וחוסמות שליחה */
  function contentProblems(subject, body) {
    const out = [];
    if (!body) out.push('צריך לכתוב את ההודעה');
    if (body.length > MAX_BODY) out.push(`ההודעה ארוכה מדי (עד ${MAX_BODY} תווים)`);
    const unknown = unknownFields(`${subject}\n${body}`);
    if (unknown.length) out.push(`שדה לא מוכר בהודעה: ${unknown.join(', ')}`);
    const hole = HOLE.exec(`${subject}\n${body}`);
    if (hole) out.push(`נשאר בהודעה מקום שלא מולא: ${hole[0]}`);
    return out;
  }

  /** שורה לכל מועמד: לאן, באיזה ערוץ, מה בדיוק ייכתב, ומי מדולג ולמה */
  function buildRows(applicants, { channel, to, address, subject, body, allow, skipEmpty, exclude }, env) {
    const out = [];
    for (const a of applicants) {
      const row = { applicant: brief(a), deliveries: [], skipped: null, notes: [], emptyFields: [], subject: '', text: '' };
      out.push(row);
      if (exclude?.has(a.id)) { row.skipped = 'הוסר מהרשימה'; row.excluded = true; continue; }
      const p = plan(a, { channel, to, address, allow }, env);
      row.notes = p.notes;
      if (!p.deliveries.length) { row.skipped = p.skipped; continue; }
      const values = fieldValues(a, env);
      const merged = mergeText(body, values);
      const subj = mergeText(subject, values, { flat: true });
      row.text = merged.text;
      row.subject = subj.text;
      row.emptyFields = uniq([...merged.empty, ...subj.empty]);
      if (!merged.text) { row.skipped = 'אחרי מילוי השדות לא נשאר טקסט בהודעה'; continue; }
      if (skipEmpty && row.emptyFields.length) { row.skipped = `שדה ריק אצלו: ${row.emptyFields.join(', ')}`; continue; }
      for (const d of p.deliveries) {
        if (d.channel === 'sms') {
          const segments = smsSegments(merged.text);
          if (segments > 10) { row.notes.push(`${d.address}: ההודעה ארוכה מדי ל־SMS (${segments} חלקים)`); continue; }
          row.deliveries.push({ ...d, text: merged.text, segments });
        } else if (d.channel === 'whatsapp' && d.via === 'template') {
          if (merged.text.length > 900) { row.notes.push(`${d.address}: ההודעה ארוכה מדי לתבנית וואטסאפ (עד 900 תווים)`); continue; }
          const inner = flatVar(merged.text);
          const params = env.waTpl.params === 1 ? [inner] : [flatVar(a.firstName, 60) || 'תלמיד יקר', inner];
          row.deliveries.push({ ...d, text: merged.text, template: env.waTpl.name, shown: params.reduce((s, v, i) => s.replaceAll(`{{${i + 1}}}`, v), env.waTpl.body || '{{1}}') });
        } else if (d.channel === 'email') row.deliveries.push({ ...d, text: merged.text, subject: subj.text || 'הודעה מהנהלת הישיבה', subjectGiven: !!subj.text });
        else row.deliveries.push({ ...d, text: merged.text.slice(0, 4000) });
      }
      if (!row.deliveries.length) row.skipped = row.notes.at(-1)?.split(': ').slice(1).join(': ') || 'אי אפשר לשלוח';
    }
    return out;
  }

  function countRows(rows) {
    const counts = { applicants: rows.length, recipients: 0, messages: 0, skipped: 0, byChannel: { email: 0, sms: 0, whatsapp: 0 }, smsParts: 0, waTemplate: 0, oneWay: 0, waiting: 0, emptyFields: 0 };
    for (const r of rows) {
      if (!r.deliveries.length) { if (!r.excluded) counts.skipped++; continue; }
      counts.recipients++;
      if (r.applicant.waitingSince) counts.waiting++;
      if (r.emptyFields.length) counts.emptyFields++;
      for (const d of r.deliveries) {
        counts.messages++; counts.byChannel[d.channel]++;
        if (d.channel === 'sms') { counts.smsParts += d.segments; if (d.oneWay) counts.oneWay++; }
        if (d.via === 'template') counts.waTemplate++;
      }
    }
    return counts;
  }

  // ===== מי מקבל =====
  async function applicantsByIds(ids) {
    const rows = (await db.query('SELECT * FROM adm_applicants WHERE id = ANY($1)', [ids])).rows.map(applicantOut);
    const map = new Map(rows.map(a => [a.id, a]));
    return ids.map(id => map.get(id)).filter(Boolean);
  }
  function cleanIds(raw) {
    if (!Array.isArray(raw)) throw fail(400, 'צריך לבחור מועמדים');
    const ids = uniq(raw.map(x => (typeof x === 'string' ? x.trim() : '')));
    if (!ids.length) throw fail(400, 'צריך לבחור מועמדים');
    if (ids.length > MAX_IDS || raw.length > MAX_IDS * 2) throw fail(400, `אפשר לשלוח לעד ${MAX_IDS} מועמדים בפעם אחת`);
    if (ids.some(id => id.length > 60)) throw fail(400, 'מזהה מועמד לא תקין');
    return ids;
  }
  /** מועמדים לפי סינון פשוט (שלב, החלטה, מה חסר, ממתינים, מסלול, תגית, דרגה). התורים המורכבים של הרשימה נשלחים כמזהים. */
  async function idsByFilter(raw) {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!f) throw fail(400, 'סינון לא תקין');
    const settings = await admSettings(db);
    const where = ['merged_into IS NULL', 'season = $1'];
    const vals = [typeof f.season === 'string' && /^[\w-]{1,12}$/.test(f.season) ? f.season : settings.season];
    const list = (v, ok) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String).filter(ok);
    const add = (sql, v) => { vals.push(v); where.push(sql.replace('?', `$${vals.length}`)); };
    const stages = list(f.stage, s => STAGE_KEYS.includes(s)); if (stages.length) add('stage = ANY(?)', stages);
    const decisions = list(f.decision, d => DECISIONS.some(x => x.key === d)); if (decisions.length) add('decision = ANY(?)', decisions);
    const grades = list(f.grade, g => GRADES.includes(g)); if (grades.length) add('grade = ANY(?)', grades);
    const missing = list(f.missing, m => /^[a-z]{2,20}$/.test(m)); if (missing.length) add('missing && ?', missing);
    const tracks = list(f.track, t => /^[a-z]{2,10}$/.test(t)); if (tracks.length) add('track = ANY(?)', tracks);
    if (typeof f.tag === 'string' && f.tag.trim()) add('? = ANY(tags)', f.tag.trim().slice(0, 60));
    if (f.waiting) where.push('waiting_since IS NOT NULL');
    if (where.length === 2) throw fail(400, 'צריך לבחור לפחות תנאי אחד לסינון');
    const rows = (await db.query(`SELECT id FROM adm_applicants WHERE ${where.join(' AND ')} ORDER BY last_name, first_name LIMIT ${MAX_IDS + 1}`, vals)).rows;
    if (rows.length > MAX_IDS) throw fail(400, `הסינון מתאים ליותר מ־${MAX_IDS} מועמדים. צריך לצמצם אותו.`);
    return rows.map(r => r.id);
  }

  /** קריאה ובדיקה של בקשת תצוגה מקדימה או שליחה */
  async function readRequest(body) {
    const b = body && typeof body === 'object' ? body : {};
    const ids = b.ids !== undefined ? cleanIds(b.ids) : b.filter !== undefined ? await idsByFilter(b.filter) : (() => { throw fail(400, 'צריך לבחור מועמדים'); })();
    const channel = b.channel === undefined ? 'auto' : b.channel;
    if (!['auto', ...CHANNELS].includes(channel)) throw fail(400, 'ערוץ לא מוכר');
    const to = b.to === undefined ? 'reach' : b.to;
    if (!AUDIENCES.some(x => x.key === to)) throw fail(400, 'נמען לא מוכר');
    let tpl = null;
    if (b.templateId != null && b.templateId !== '') {
      if (typeof b.templateId !== 'string') throw fail(400, 'תבנית לא תקינה');
      tpl = (await db.query('SELECT * FROM adm_templates WHERE id = $1', [b.templateId])).rows[0];
      if (!tpl) throw fail(404, 'התבנית לא נמצאה');
    }
    for (const k of ['subject', 'body', 'address']) if (b[k] != null && typeof b[k] !== 'string') throw fail(400, 'בקשה לא תקינה');
    const text = b.body != null ? clean(b.body, MAX_BODY + 1) : clean(tpl?.body, MAX_BODY + 1);
    const subject = (b.subject != null ? clean(b.subject, 250) : clean(tpl?.subject, 250)).replace(/\n+/g, ' ');
    const address = b.address ? clean(b.address, 254) : null;
    if (address && ids.length !== 1) throw fail(400, 'כתובת מסוימת אפשר לבחור רק כששולחים למועמד אחד');
    const exclude = new Set(Array.isArray(b.exclude) ? b.exclude.filter(x => typeof x === 'string').slice(0, MAX_IDS) : []);
    // התבנית קובעת לאילו ערוצים היא מתאימה רק כשהנוסח שלה לא שונה (מי שערך את הטקסט בחר בעצמו)
    const allow = tpl && channel === 'auto' && b.body == null ? (tpl.channels ?? []).filter(ch => CHANNELS.includes(ch)) : null;
    return { ids, channel, to, tpl, subject, body: text, address, exclude, allow, skipEmpty: b.skipEmpty === true };
  }

  async function preview(body) {
    const r = await readRequest(body);
    const applicants = await applicantsByIds(r.ids);
    const env = await loadEnv(applicants);
    const rows = buildRows(applicants, r, env);
    const found = new Set(applicants.map(a => a.id));
    for (const id of r.ids) if (!found.has(id)) rows.push({ applicant: { id, name: '(לא נמצא)' }, deliveries: [], skipped: 'המועמד לא נמצא', notes: [], emptyFields: [], subject: '', text: '' });
    return { r, rows, env, problems: contentProblems(r.subject, r.body) };
  }
  const envOut = env => ({
    whatsapp: { connected: !!env.client, template: env.waTpl ? { name: env.waTpl.name, body: env.waTpl.body } : null },
    sms: { configured: !!ctx.transports?.sms, israel: smsIsrael() },
    email: { mailbox: env.box?.address ?? null, configured: !!env.box || !!ctx.transports?.email },
  });

  // ===== רישום ושליחה =====
  /**
   * רישום ההודעות של מועמד אחד כ"בשליחה", בפעולה אחת. מה שכבר נרשם עם אותו מזהה שליחה לא נרשם שוב (ולכן לא נשלח שוב).
   * once: הודעה אוטומטית: אם כבר נרשמה למועמד הודעה כלשהי עם המזהה הזה, לא נרשם דבר.
   */
  async function claim({ applicantId, batchId, deliveries, templateId = null, userId = null, once = false }) {
    return db.tx(async q => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`adm-msg:${batchId}:${applicantId}`]);
      const prev = (await q.query('SELECT id, channel, address, status, error FROM adm_messages WHERE batch_id = $1 AND applicant_id = $2', [batchId, applicantId])).rows;
      if (once && prev.length) return deliveries.map(d => ({ ...d, already: true, id: Number(prev[0].id), status: prev[0].status, error: prev[0].error }));
      const out = [];
      for (const d of deliveries) {
        const hit = prev.find(p => p.channel === d.channel && p.address === d.address);
        if (hit) { out.push({ ...d, already: true, id: Number(hit.id), status: hit.status, error: hit.error }); continue; }
        const row = (await q.query(`INSERT INTO adm_messages (applicant_id, direction, channel, address, subject, body, status, template_id, batch_id, sent_by, at)
          VALUES ($1,'out',$2,$3,$4,$5,'queued',$6,$7,$8,$9) RETURNING id`, [applicantId, d.channel, d.address, d.channel === 'email' ? d.subject : null, d.text, templateId, batchId, userId, now()])).rows[0];
        out.push({ ...d, already: false, id: Number(row.id), status: 'queued', error: null });
      }
      return out;
    });
  }

  const retrying = async fn => {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); }
      catch (e) { if (attempt >= 3 || e?.uncertain || !/\b429\b|rate|quota|\b5\d\d\b/i.test(String(e?.message ?? e))) throw e; await new Promise(r => setTimeout(r, 1500 * 2 ** attempt)); }
    }
  };
  async function waOpen(phone) {
    const last = (await db.query("SELECT max(at) AS at FROM wa_messages WHERE phone = $1 AND direction = 'in'", [phone])).rows[0]?.at;
    return !!last && now().getTime() - new Date(last).getTime() < WA_WINDOW;
  }
  /** הודעת וואטסאפ אחת: בתוך חלון 24 השעות טקסט חופשי, מחוצה לו רק בתבנית המאושרת. נרשמת גם בשיחות הוואטסאפ הכלליות (כדי ש"נמסר / נקרא / נכשל" יגיעו). */
  async function sendWhatsApp(phone, text, { firstName = '', userId = null } = {}) {
    const client = ctx.whatsapp?.() ?? null;
    if (!client) throw fail(503, 'וואטסאפ לא מחובר');
    if ((await db.query('SELECT 1 FROM wa_optouts WHERE phone = $1', [phone])).rows.length) throw fail(409, 'המספר ביקש להפסיק לקבל הודעות בוואטסאפ');
    let kind = 'text'; let template = null; let r;
    if (await waOpen(phone)) r = await client.sendText(phone, text.slice(0, 4000));
    else {
      const tpl = await approvedTemplate(client, (await config()).waTemplate);
      if (!tpl) throw fail(409, 'המועמד לא כתב לנו בוואטסאפ ב־24 השעות האחרונות, ואין תבנית מאושרת לפתיחת שיחה. אפשר לשלוח במייל או ב־SMS.');
      if (text.length > 900) throw fail(400, 'ההודעה ארוכה מדי לתבנית וואטסאפ (עד 900 תווים)');
      kind = 'template'; template = tpl.name;
      r = await client.sendTemplate(phone, tpl.name, tpl.language, tpl.params === 1 ? [flatVar(text)] : [flatVar(firstName, 60) || 'תלמיד יקר', flatVar(text)]);
    }
    const waId = r?.id ? String(r.id) : null;
    await db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, template, status, user_id, at) VALUES ($1,'out',$2,$3,$4,$5,'sent',$6,$7) ON CONFLICT (wa_id) DO NOTHING",
      [waId, phone, kind, ctx.cipher.encrypt(text), template, userId, now()]).catch(error => console.error('admissions: wa log', error.message));
    return waId;
  }
  /** מייל אחד. מהתיבה של ההנהלה כשהיא מחוברת (reply: בתוך השרשור של המייל שהמועמד שלח), אחרת דרך transports.email. מחזיר מזהה או null. */
  async function sendEmail(to, subject, text, { reply = null } = {}) {
    const box = await mailbox();
    if (box) {
      let extra = {};
      if (reply?.threadId && ctx.mail.getThread) {
        try {
          const t = await ctx.mail.getThread(reply.account ?? box.key, reply.threadId);
          const last = t.messages.at(-1);
          if (last) extra = { threadId: t.id, inReplyTo: last.messageId ?? undefined, references: [last.references, last.messageId].filter(Boolean).join(' ') || undefined };
        } catch { /* השרשור לא נמצא: המייל יוצא כשרשור חדש */ }
      }
      const r = await retrying(() => ctx.mail.send(box.key, { to: [to], cc: [], subject, text, ...extra }));
      return r?.id ? `${box.key}:${r.threadId ?? ''}/${r.id}` : null;
    }
    if (!ctx.transports?.email) throw fail(503, 'שליחת מייל לא הוגדרה');
    await retrying(() => ctx.transports.email(to, subject, text));
    return null;
  }

  /** השליחה עצמה של הודעה שנרשמה כ"בשליחה". מחזיר { status, error }. clear: ההודעה היא תשובה (מסירה את "ממתין לתשובה"). */
  async function deliver(m, { firstName = '', userId = null, clear = false, reply = null, auto = false } = {}) {
    let ref = null;
    try {
      if (m.channel === 'sms') {
        const st = smsState(m.address);
        if (!st.ok) throw fail(409, st.reason);
        await ctx.transports.sms(m.address, m.body);
      } else if (m.channel === 'email') ref = await sendEmail(m.address, m.subject || 'הודעה מהנהלת הישיבה', m.body, { reply });
      else if (m.channel === 'whatsapp') ref = await sendWhatsApp(m.address, m.body, { firstName, userId });
      else throw fail(400, 'ערוץ לא מוכר');
    } catch (error) {
      const reason = `${error?.uncertain ? 'לא ברור אם ההודעה יצאה: ' : ''}${String(error?.message ?? 'תקלה בשליחה').slice(0, 260)}`;
      await db.tx(async q => {
        await q.query("UPDATE adm_messages SET status = 'failed', error = $2, at = $3 WHERE id = $1", [m.id, reason, now()]);
        await logEvent(q, m.applicant_id, 'message.failed', { channel: m.channel, address: m.address, error: reason, messageId: Number(m.id) }, { actor: userId ? 'staff' : 'system', userId });
      });
      return { status: 'failed', error: reason };
    }
    const at = now();
    await db.tx(async q => {
      await q.query("UPDATE adm_messages SET status = 'sent', error = NULL, external_ref = $2, at = $3 WHERE id = $1", [m.id, ref ? refOf(ref, m.applicant_id) : null, at]);
      if (clear) {
        await q.query("UPDATE adm_messages SET handled_at = $2, handled_by = $3 WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL", [m.applicant_id, at, userId]);
        await q.query('UPDATE adm_applicants SET waiting_since = NULL, last_out_at = $2, updated_at = now() WHERE id = $1', [m.applicant_id, at]);
        // אותה שאלה נרשמה גם בתיק של אח שחולק את הכתובת: התשובה נשלחה למי ששאל, ולכן היא סגורה גם שם
        await rewait(q, (await q.query("UPDATE adm_messages SET handled_at = $2, handled_by = $3 WHERE direction = 'in' AND handled_at IS NULL AND applicant_id <> $1 AND address = $4 AND at <= $2 RETURNING applicant_id",
          [m.applicant_id, at, userId, m.address])).rows.map(r => r.applicant_id));
      } else await q.query('UPDATE adm_applicants SET last_out_at = $2, updated_at = now() WHERE id = $1', [m.applicant_id, at]);
      await logEvent(q, m.applicant_id, 'message.sent', { channel: m.channel, address: m.address, messageId: Number(m.id), templateId: m.template_id ?? null, auto: auto || undefined, subject: m.subject ?? undefined },
        { actor: userId ? 'staff' : 'system', userId });
    });
    await ctx.emit?.('message.out', m.applicant_id, { channel: m.channel });
    return { status: 'sent', error: null };
  }

  /** אחרי שהודעות סומנו כמטופלות אצל מועמדים אחרים (אחים): "ממתין מאז" שלהם מחושב מחדש ממה שנשאר פתוח */
  async function rewait(q, ids) {
    for (const id of uniq(ids)) {
      await q.query("UPDATE adm_applicants SET waiting_since = (SELECT min(at) FROM adm_messages WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL), updated_at = now() WHERE id = $1", [id]);
    }
  }

  /** תשובה במייל למועמד אחד נכנסת לשרשור של המייל האחרון שהוא שלח מאותה כתובת (כשהנושא לא שונה) */
  async function replyThread(applicantId, address, subject) {
    const last = (await db.query(`SELECT subject, external_ref FROM adm_messages WHERE applicant_id = $1 AND direction = 'in' AND channel = 'email' AND lower(address) = $2 AND external_ref IS NOT NULL
      ORDER BY at DESC, id DESC LIMIT 1`, [applicantId, address])).rows[0];
    const m = /^([\w-]+):([^/]+)\/(.+)$/.exec(refId(last?.external_ref));
    if (!m) return null;
    const re = /^\s*re:/i.test(last.subject ?? '') ? String(last.subject).trim() : `Re: ${String(last.subject ?? '').trim()}`;
    if (subject && subject.trim() !== re) return null;
    return { account: m[1], threadId: m[2], subject: re };
  }

  /**
   * שליחה של שורות שתוכננו (buildRows). עד SYNC_MAX הודעות: מחכים לתוצאה. יותר: השליחה ממשיכה ברקע, והמסך עוקב לפי batchId.
   * @returns {{ batchId, total, sent, failed, queued, already, results, sending? }}
   */
  async function sendRows(me, rows, { batchId, templateId = null, clear = false, auto = false, single = false, wait = false }) {
    const jobs = [];
    for (const row of rows) {
      if (!row.deliveries.length) continue;
      // תשובה אישית במייל נכנסת לשרשור של המייל שהמועמד שלח (כשלא נכתב נושא אחר)
      if (single && !auto) for (const d of row.deliveries) {
        if (d.channel !== 'email') continue;
        d.reply = await replyThread(row.applicant.id, d.address, d.subjectGiven ? d.subject : '').catch(() => null);
        if (d.reply) d.subject = d.reply.subject;
      }
      const claimed = await claim({ applicantId: row.applicant.id, batchId, deliveries: row.deliveries, templateId, userId: me?.id ?? null, once: auto });
      for (const c of claimed) jobs.push({ ...c, applicantId: row.applicant.id, name: row.applicant.name, firstName: row.applicant.firstName });
    }
    const fresh = jobs.filter(j => !j.already);
    const run = async () => {
      let failed = 0;
      for (const j of fresh) {
        const m = { id: j.id, applicant_id: j.applicantId, channel: j.channel, address: j.address, subject: j.subject ?? null, body: j.text, template_id: templateId };
        let r;
        try { r = await deliver(m, { firstName: j.firstName, userId: me?.id ?? null, clear, reply: j.reply ?? null, auto }); }
        catch (error) {
          // תקלה במסד בזמן הרישום: ההודעה לא נשארת "בשליחה" לנצח
          r = { status: 'failed', error: `לא ברור אם ההודעה יצאה: ${String(error.message ?? '').slice(0, 200)}` };
          await db.query("UPDATE adm_messages SET status = 'failed', error = $2 WHERE id = $1 AND status = 'queued'", [j.id, r.error]).catch(() => {});
        }
        Object.assign(j, r);
        if (r.status === 'failed') failed++;
      }
      if (failed) {
        recordFault(db, { kind: 'admissions', severity: 'warn', summary: `קבלת תלמידים: ${failed} הודעות למועמדים לא נשלחו`, userId: me?.id ?? null,
          details: { batchId, failed, total: fresh.length, first: fresh.find(j => j.status === 'failed')?.error ?? null } }).catch(() => {});
      }
    };
    const out = j => ({ id: j.id, applicantId: j.applicantId, name: j.name, channel: j.channel, address: j.address, status: j.status, error: j.error ?? null, already: !!j.already });
    const summary = () => ({ batchId, total: jobs.length, sent: jobs.filter(j => j.status === 'sent').length, failed: jobs.filter(j => j.status === 'failed').length,
      queued: jobs.filter(j => j.status === 'queued').length, already: jobs.filter(j => j.already).length, results: jobs.map(out) });
    if (wait || fresh.length <= SYNC_MAX) { await run(); return summary(); }
    const p = run().catch(error => console.error('admissions: bulk send', error)).finally(() => background.delete(p));
    background.add(p);
    return { ...summary(), sending: true };
  }

  async function batchStatus(batchKeys) {
    const rows = (await db.query(`SELECT m.id, m.applicant_id, m.channel, m.address, m.status, m.error, m.at, a.first_name, a.last_name FROM adm_messages m
      LEFT JOIN adm_applicants a ON a.id = m.applicant_id WHERE m.batch_id = ANY($1) ORDER BY m.id`, [batchKeys])).rows;
    const results = rows.map(r => ({ id: Number(r.id), applicantId: r.applicant_id, name: applicantName({ firstName: r.first_name, lastName: r.last_name }), channel: r.channel, address: r.address, status: r.status, error: r.error ?? null }));
    return { total: results.length, sent: results.filter(r => r.status === 'sent').length, failed: results.filter(r => r.status === 'failed').length, queued: results.filter(r => r.status === 'queued').length,
      sending: results.some(r => r.status === 'queued'), results };
  }

  function cleanBatchId(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw !== 'string' || !/^[\w-]{8,64}$/.test(raw)) throw fail(400, 'מזהה שליחה לא תקין');
    return raw;
  }
  const randomKey = () => sha256(`${Date.now()}:${Math.random()}:${process.hrtime.bigint()}`).slice(0, 24);

  /**
   * שליחה למועמדים (הנתיב של המסכים, וגם של send). clearWaiting: ההודעה היא תשובה למה שכתבו; ברירת המחדל: רק כששולחים למועמד אחד.
   */
  async function sendMany(me, body, { auto = false, wait = false } = {}) {
    const { r, rows, problems } = await preview(body);
    if (problems.length) throw fail(400, problems[0]);
    const clear = !auto && (body?.clearWaiting === undefined ? r.ids.length === 1 : body.clearWaiting === true);
    const raw = auto ? String(body.batchId) : cleanBatchId(body?.batchId) ?? randomKey();
    const batchId = auto ? raw : `${clear ? 'a' : 'b'}:${raw}`;
    // אותו מזהה שליחה עם סימון אחר של "תשובה": עדיין אותה שליחה (לא שולחים שוב)
    const other = auto ? null : `${clear ? 'b' : 'a'}:${raw}`;
    const dup = other ? (await db.query('SELECT 1 FROM adm_messages WHERE batch_id = $1 LIMIT 1', [other])).rows.length > 0 : false;
    const out = await sendRows(me, rows, { batchId: dup ? other : batchId, templateId: r.tpl?.id ?? null, clear: dup ? !clear : clear, auto, single: r.ids.length === 1, wait });
    const skipped = rows.filter(x => !x.deliveries.length && !x.excluded).map(x => ({ applicantId: x.applicant.id, name: x.applicant.name, reason: x.skipped }));
    if (!auto && me) await admAudit(db, me, 'message.send', raw, { applicants: r.ids.length, messages: out.total, channel: r.channel, to: r.to, templateId: r.tpl?.id ?? null }).catch(() => {});
    return { ...out, batchId: raw, skipped };
  }

  /**
   * המקום היחיד ששולח הודעה למועמד (גם לשאר חלקי המודול). me: מי שולח (null = המערכת).
   * @param {{ applicantId: string, channel?: string, address?: string, to?: string, subject?: string, body?: string, templateId?: string, batchId?: string, keepWaiting?: boolean }} message
   * @returns {Promise<{ ok: boolean, status: 'sent' | 'failed' | 'skipped', id?: number, channel?: string, address?: string, error?: string, results: object[], skipped: object[] }>}
   */
  async function send(me, message = {}) {
    if (!message.applicantId || typeof message.applicantId !== 'string') throw fail(400, 'חסר מועמד');
    const out = await sendMany(me, { ids: [message.applicantId], channel: message.channel ?? 'auto', to: message.to, address: message.address, subject: message.subject, body: message.body,
      templateId: message.templateId, batchId: message.batchId, clearWaiting: message.keepWaiting ? false : undefined }, { wait: true });
    const first = out.results[0] ?? null;
    if (!first) return { ok: false, status: 'skipped', error: out.skipped[0]?.reason ?? 'אין כתובת לשלוח אליה', results: [], skipped: out.skipped };
    return { ok: out.results.every(x => x.status === 'sent'), status: first.status, id: first.id, channel: first.channel, address: first.address, error: first.error ?? undefined, results: out.results, skipped: out.skipped };
  }

  /**
   * הודעה למי שאינו מועמד (ממליץ, למשל). לא נרשמת בתכתובת של מועמד.
   * @param to כתובת מייל, מספר טלפון, או { email, phone, name }
   * @param {{ subject?: string, body?: string, text?: string, channel?: 'auto' | 'email' | 'sms' | 'whatsapp' }} message
   * @param {{ me?: object }} options
   * @returns {Promise<{ ok: boolean, channel?: string, address?: string, error?: string }>} תקלה בשליחה חוזרת כ־ok: false עם הסיבה (לא נזרקת)
   */
  async function sendTo(to, message = {}, { me = null } = {}) {
    const target = typeof to === 'string' ? (to.includes('@') ? { email: to } : { phone: to }) : (to ?? {});
    const email = target.email && validEmail(normEmail(target.email)) ? normEmail(target.email) : null;
    const phone = intlPhone(target.phone);
    const text = clean(message.body ?? message.text, MAX_BODY);
    const subject = clean(message.subject, 250).replace(/\n+/g, ' ') || 'הודעה מהנהלת הישיבה';
    const want = message.channel ?? 'auto';
    if (!text) return { ok: false, error: 'צריך לכתוב את ההודעה' };
    if (!['auto', ...CHANNELS].includes(want)) return { ok: false, error: 'ערוץ לא מוכר' };
    const order = want === 'auto' ? ['email', 'whatsapp', 'sms'] : [want];
    let lastError = email || phone ? null : 'אין כתובת מייל או מספר טלפון תקינים';
    for (const ch of order) {
      try {
        if (ch === 'email') { if (!email) { lastError ??= 'אין כתובת מייל'; continue; } await sendEmail(email, subject, text); }
        else if (!phone) { lastError ??= 'אין מספר טלפון'; continue; }
        else if (ch === 'sms') { const st = smsState(phone); if (!st.ok) { lastError = st.reason; continue; } await ctx.transports.sms(phone, text); }
        else await sendWhatsApp(phone, text, { firstName: clean(target.name, 60), userId: me?.id ?? null });
        const address = ch === 'email' ? email : phone;
        await admAudit(db, me, 'message.sendTo', address, { channel: ch }).catch(() => {});
        return { ok: true, channel: ch, address };
      } catch (error) { lastError = String(error?.message ?? 'תקלה בשליחה').slice(0, 260); }
    }
    return { ok: false, error: lastError ?? 'אי אפשר לשלוח' };
  }

  // ===== תבניות =====
  const templateOut = t => ({ id: t.id, title: t.title, trigger: t.trigger ?? '', channels: t.channels ?? [], subject: t.subject ?? '', body: t.body, auto: !!t.auto, active: !!t.active, sort: t.sort,
    builtIn: DEFAULT_TEMPLATES.some(d => d.id === t.id), updatedAt: t.updated_at });
  /** תבניות ברירת המחדל נזרעות פעם אחת (כולן בלי שליחה אוטומטית). restore: מחזיר את מה שנמחק, בלי לדרוס מה שנערך. */
  async function ensureTemplates({ restore = false, auto = [] } = {}) {
    const cfg = await config();
    if (cfg.seeded && !restore) return 0;
    let added = 0;
    for (const [i, t] of DEFAULT_TEMPLATES.entries()) {
      added += (await db.query(`INSERT INTO adm_templates (id, title, trigger, channels, subject, body, auto, active, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [t.id, t.title, t.trigger, t.channels, t.subject, t.body, auto.includes(t.id), (i + 1) * 10])).rows.length;
    }
    if (!cfg.seeded) await saveConfig({ seeded: true });
    return added;
  }

  // ===== הודעות נכנסות =====
  /** רישום הודעה נכנסת למועמד, פעם אחת (לפי external_ref). מחזיר את מזהה ההודעה, או null אם כבר נרשמה. */
  async function storeIn(q, { applicantId, channel, address, subject = null, body, ref, at, handled = false }) {
    const row = (await q.query(`INSERT INTO adm_messages (applicant_id, direction, channel, address, subject, body, status, external_ref, at, handled_at)
      VALUES ($1,'in',$2,$3,$4,$5,'received',$6,$7,$8) ON CONFLICT (channel, external_ref) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id`,
    [applicantId, channel, address, subject, body, ref ? refOf(ref, applicantId) : null, at, handled ? at : null])).rows[0];
    return row ? Number(row.id) : null;
  }
  const NO_TEXT = { image: 'תמונה', document: 'קובץ', audio: 'הודעה קולית', video: 'סרטון', sticker: 'מדבקה', location: 'מיקום' };
  const STOP = /^\s*(הסר|הסרה|הסירו|stop|unsubscribe|התחל|הצטרף|start)\s*[.!]?\s*$/i;

  /**
   * הודעה נכנסת שהשרת קיבל. sms: { id, inboxId, phone, text, at } · whatsapp: { waId, phone, kind, text, at }.
   * אם המספר רשום בתיק של מועמד במחזור הנוכחי, ההודעה נכנסת לתכתובת שלו (ושל כל אח שחולק את המספר), והוא מסומן "ממתין לתשובה שלנו".
   * מספר שאינו של מועמד: לא נשמר כאן דבר.
   */
  async function incoming(channel, message) {
    if (!['sms', 'whatsapp'].includes(channel) || !message || typeof message !== 'object') return { applicants: [] };
    if (channel === 'whatsapp' && message.kind === 'reaction') return { applicants: [] };
    const phone = intlPhone(message.phone);
    const tail = phoneTail(phone ?? message.phone);
    if (tail.length < 7) return { applicants: [] };
    const settings = await admSettings(db);
    const hits = (await db.query('SELECT id, phone, father_phone, mother_phone, assembly_phone, phones, student_id FROM adm_applicants WHERE season = $1 AND merged_into IS NULL', [settings.season])).rows
      .filter(r => [r.phone, r.father_phone, r.mother_phone, r.assembly_phone, ...(r.phones ?? [])].some(p => p && phoneTail(p) === tail));
    if (!hits.length) return { applicants: [] };
    const at = new Date(message.at ?? now());
    const when = Number.isNaN(at.getTime()) ? now() : at;
    const text = clean(message.text, 4000) || `(${NO_TEXT[message.kind] ?? 'הודעה בלי טקסט'})`;
    const id = channel === 'whatsapp' ? message.waId : message.inboxId ?? message.id;
    const ref = id != null && id !== '' ? (channel === 'whatsapp' ? String(id) : `sms:${id}`) : `h:${sha256(`${tail}|${when.toISOString()}|${text}`).slice(0, 24)}`;
    const stored = [];
    for (const a of hits) {
      // מועמד שכבר נפתח כתלמיד: ההודעה נשמרת בתכתובת, אבל לא פותחת "ממתין לתשובה" (הטיפול בו עבר למסכי התלמידים)
      const quiet = !!a.student_id || STOP.test(text);
      const added = await db.tx(async q => {
        const mid = await storeIn(q, { applicantId: a.id, channel, address: phone ?? String(message.phone), body: text, ref, at: when, handled: quiet });
        if (!mid) return null;
        await q.query(`UPDATE adm_applicants SET last_in_at = GREATEST(last_in_at, $2::timestamptz), updated_at = now()${quiet ? '' : ', waiting_since = COALESCE(waiting_since, $2::timestamptz)'} WHERE id = $1`, [a.id, when]);
        await logEvent(q, a.id, 'message.in', { channel, address: phone, messageId: mid, shared: hits.length > 1 || undefined }, { actor: 'applicant' });
        return mid;
      });
      if (added) { stored.push(a.id); await ctx.emit?.('message.in', a.id, { channel }); }
    }
    return { applicants: stored };
  }

  /** שאלה שהמועמד כתב באזור האישי באתר הציבורי */
  async function siteMessage(applicantId, text) {
    const body = clean(text, 2000);
    if (!body) throw fail(400, 'צריך לכתוב את ההודעה');
    const a = (await db.query('SELECT id, merged_into, student_id FROM adm_applicants WHERE id = $1', [String(applicantId ?? '')])).rows[0];
    if (!a) throw fail(404, 'המועמד לא נמצא');
    const target = a.merged_into ?? a.id;
    const at = now();
    const id = await db.tx(async q => {
      const mid = await storeIn(q, { applicantId: target, channel: 'site', address: null, body, ref: null, at });
      await q.query('UPDATE adm_applicants SET last_in_at = GREATEST(last_in_at, $2::timestamptz), waiting_since = COALESCE(waiting_since, $2::timestamptz), updated_at = now() WHERE id = $1', [target, at]);
      await logEvent(q, target, 'message.in', { channel: 'site', messageId: mid }, { actor: 'applicant' });
      return mid;
    });
    await ctx.emit?.('message.in', target, { channel: 'site' });
    return { ok: true, id };
  }

  // ===== קליטה ממקורות אחרים: מה שנשלח או התקבל שלא דרך המודול (תיבת המייל, שיחות הוואטסאפ, הודעות SMS שנקלטו) =====
  /** אחרי קליטה: הודעה נכנסת שנענתה אחריה מסומנת כמטופלת, תשובה שנשלחה ממסך אחר מסירה את "ממתין", והודעה שלא נענתה מסמנת אותו */
  async function settle(q, a, { ins = [], outs = [] }) {
    if (!ins.length && !outs.length) return;
    const quiet = !!a.studentId;
    for (const id of ins) {
      await q.query(`UPDATE adm_messages m SET handled_at = COALESCE((SELECT min(o.at) FROM adm_messages o WHERE (o.applicant_id = m.applicant_id OR (m.address IS NOT NULL AND o.address = m.address)) AND o.direction = 'out' AND o.status = 'sent'
          AND o.channel <> 'note' AND o.at > m.at AND (o.batch_id IS NULL OR o.batch_id LIKE 'a:%')), $2) WHERE m.id = $1 AND m.handled_at IS NULL`, [id, quiet ? now() : null]);
    }
    for (const o of outs) await q.query("UPDATE adm_messages SET handled_at = $2 WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL AND at < $2", [a.id, o.at]);
    const open = (await q.query("SELECT min(at) AS at FROM adm_messages WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL", [a.id])).rows[0]?.at ?? null;
    const lastOut = outs.reduce((m, o) => Math.max(m, new Date(o.at).getTime()), 0);
    const cur = (await q.query('SELECT waiting_since FROM adm_applicants WHERE id = $1', [a.id])).rows[0]?.waiting_since ?? null;
    let waiting = cur;
    if (open) waiting = cur && new Date(cur) < new Date(open) ? cur : open;
    else if (cur && lastOut >= new Date(cur).getTime()) waiting = null;
    await q.query(`UPDATE adm_applicants SET waiting_since = $2,
      last_in_at = GREATEST(last_in_at, (SELECT max(at) FROM adm_messages WHERE applicant_id = $1 AND direction = 'in')),
      last_out_at = GREATEST(last_out_at, (SELECT max(at) FROM adm_messages WHERE applicant_id = $1 AND direction = 'out' AND status = 'sent' AND channel <> 'note')), updated_at = now() WHERE id = $1`, [a.id, waiting]);
  }
  /** הודעה יוצאת שנשלחה שלא מכאן (ממסך המייל או הוואטסאפ הכללי). מחזיר true אם נרשמה עכשיו. */
  async function storeOut(q, { applicantId, channel, address, subject = null, body, ref, at, status = 'sent', error = null }) {
    return (await q.query(`INSERT INTO adm_messages (applicant_id, direction, channel, address, subject, body, status, error, external_ref, at)
      VALUES ($1,'out',$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (channel, external_ref) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id`,
    [applicantId, channel, address, subject, body, status, error, refOf(ref, applicantId), at])).rows.length > 0;
  }
  /** המזהים שכבר רשומים (אצל כל מועמד) מתוך רשימה: הודעה שהמודול שלח למועמד אחד לא נרשמת שוב אצל אחיו */
  async function knownRefs(q, channel, ids) {
    if (!ids.length) return new Map();
    const rows = (await q.query("SELECT external_ref, applicant_id, direction FROM adm_messages WHERE channel = $1 AND external_ref IS NOT NULL AND split_part(external_ref, '#', 1) = ANY($2)", [channel, ids])).rows;
    const map = new Map();
    for (const r of rows) { const k = refId(r.external_ref); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
    return map;
  }
  const decrypt = token => { try { return token ? ctx.cipher.decrypt(token) : ''; } catch { return '(לא ניתן לפענח)'; } };

  async function absorbPhones(a) {
    const phones = contactsOf(a).filter(c => c.kind === 'phone').map(c => c.value);
    if (!phones.length) return;
    const wa = (await db.query('SELECT id, wa_id, direction, phone, kind, body_enc, status, error, at FROM wa_messages WHERE phone = ANY($1) ORDER BY at DESC, id DESC LIMIT 300', [phones])).rows.reverse();
    const sms = (await db.query('SELECT id, inbox_id, phone, body_enc, received_at FROM sms_incoming WHERE phone = ANY($1) ORDER BY received_at DESC LIMIT 200', [phones])).rows.reverse();
    if (!wa.length && !sms.length) return;
    await db.tx(async q => {
      const ins = []; const outs = [];
      const waRef = r => String(r.wa_id ?? `wa-row:${r.id}`);
      const known = await knownRefs(q, 'whatsapp', wa.map(waRef));
      for (const r of wa) {
        if (r.kind === 'reaction') continue;
        const ref = waRef(r);
        const have = known.get(ref) ?? [];
        if (have.some(k => k.applicant_id === a.id)) continue;
        const text = decrypt(r.body_enc) || `(${NO_TEXT[r.kind] ?? 'הודעה בלי טקסט'})`;
        if (r.direction === 'in') { const id = await storeIn(q, { applicantId: a.id, channel: 'whatsapp', address: r.phone, body: text.slice(0, 4000), ref, at: r.at }); if (id) ins.push(id); }
        else if (!have.length && await storeOut(q, { applicantId: a.id, channel: 'whatsapp', address: r.phone, body: text.slice(0, 4000), ref, at: r.at, status: r.status === 'failed' ? 'failed' : 'sent', error: r.status === 'failed' ? (r.error ?? 'ההודעה לא נמסרה') : null })) {
          if (r.status !== 'failed') outs.push({ at: r.at });
        }
      }
      const knownSms = await knownRefs(q, 'sms', sms.map(r => `sms:${r.inbox_id}`));
      for (const r of sms) {
        if ((knownSms.get(`sms:${r.inbox_id}`) ?? []).some(k => k.applicant_id === a.id)) continue;
        const id = await storeIn(q, { applicantId: a.id, channel: 'sms', address: r.phone, body: decrypt(r.body_enc).slice(0, 4000), ref: `sms:${r.inbox_id}`, at: r.received_at });
        if (id) ins.push(id);
      }
      await settle(q, a, { ins, outs });
    });
  }

  /** אותו מייל כבר רשום אצל המועמד (הוא נמצא גם בתיבה השנייה של ההנהלה, או שנשלח מכאן ונרשם בלי מזהה) */
  async function seenMail(q, applicantId, direction, address, at, body) {
    return (await q.query(`SELECT 1 FROM adm_messages WHERE applicant_id = $1 AND channel = 'email' AND direction = $2 AND lower(address) = $3
      AND (at = $4::timestamptz OR (body = $5 AND at BETWEEN $4::timestamptz - interval '10 minutes' AND $4::timestamptz + interval '10 minutes')) LIMIT 1`, [applicantId, direction, address, at, body])).rows.length > 0;
  }

  /** רישום ההודעות של שרשור מייל אחד אצל המועמדים שהכתובות שלהם מופיעות בו. targets: כתובת ← מועמדים */
  async function absorbThread(account, threadId, targets) {
    const t = await ctx.mail.getThread(account, threadId);
    const perApplicant = new Map();
    const note = (a, kind, value) => { if (!perApplicant.has(a.id)) perApplicant.set(a.id, { a, ins: [], outs: [] }); perApplicant.get(a.id)[kind].push(value); };
    const msgs = (t.messages ?? []).filter(m => m?.id);
    await db.tx(async q => {
      const known = await knownRefs(q, 'email', msgs.map(m => `${account}:${t.id}/${m.id}`));
      for (const m of msgs) {
        const ref = `${account}:${t.id}/${m.id}`;
        const have = known.get(ref) ?? [];
        const body = String(m.text ?? m.snippet ?? '').slice(0, 20_000);
        const subject = String(m.subject ?? '').slice(0, 250) || null;
        if (!m.sent) {
          const from = normEmail(m.from?.email);
          for (const a of targets.get(from) ?? []) {
            if (have.some(k => k.applicant_id === a.id) || await seenMail(q, a.id, 'in', from, m.at, body)) continue;
            const id = await storeIn(q, { applicantId: a.id, channel: 'email', address: from, subject, body, ref, at: m.at });
            if (id) { note(a, 'ins', id); await logEvent(q, a.id, 'message.in', { channel: 'email', address: from, messageId: id }, { actor: 'applicant' }); }
          }
        } else if (!have.length) {
          // מייל שנשלח ממסך המייל הכללי אל כתובת של מועמד: נרשם כתשובה שלנו
          const done = new Set();
          for (const rcpt of [...(m.to ?? []), ...(m.cc ?? [])]) {
            const to = normEmail(rcpt?.email);
            for (const a of targets.get(to) ?? []) {
              if (done.has(a.id)) continue;
              done.add(a.id);
              if (await seenMail(q, a.id, 'out', to, m.at, body)) continue;
              if (await storeOut(q, { applicantId: a.id, channel: 'email', address: to, subject, body, ref, at: m.at })) note(a, 'outs', { at: m.at });
            }
          }
        }
      }
      for (const { a, ins, outs } of perApplicant.values()) await settle(q, a, { ins, outs });
    });
    return [...perApplicant.values()].filter(x => x.ins.length).map(x => x.a.id);
  }

  const mailSeen = new Map();       // מועמד ← מתי נקראה התיבה בשבילו (כדי שפתיחה חוזרת של התיק לא תקרא שוב מיד)
  async function absorbMail(a, { force = false } = {}) {
    const emails = contactsOf(a).filter(c => c.kind === 'email').map(c => c.value);
    const accounts = emails.length ? await mailAccounts() : [];
    if (!accounts.length) return;
    if (!force && Date.now() - (mailSeen.get(a.id) ?? 0) < 120_000) return;
    mailSeen.set(a.id, Date.now());
    if (mailSeen.size > 3000) mailSeen.clear();
    const targets = new Map(emails.map(e => [e, [a]]));
    const group = emails.map(e => `"${e}"`).join(' OR ');
    const have = new Map();
    for (const r of (await db.query("SELECT external_ref FROM adm_messages WHERE applicant_id = $1 AND channel = 'email' AND external_ref IS NOT NULL", [a.id])).rows) {
      const k = refId(r.external_ref).split('/')[0];
      have.set(k, (have.get(k) ?? 0) + 1);
    }
    const fresh = [];
    const processed = new Set();   // מזהה שרשור שכבר נקרא: אותו שרשור לא נקרא שוב מחשבון שני (בהדגמה שני החשבונות מחזירים אותו שרשור, ומזהי Gmail ייחודיים לחשבון, ולכן אין התנגשות אמיתית)
    for (const account of accounts) {
      const list = await ctx.mail.listThreads(account, { q: `{from:(${group}) to:(${group}) cc:(${group})}`, label: 'ALL', max: 20 });
      for (const t of list.threads ?? []) {
        if (processed.has(t.id)) continue;
        processed.add(t.id);
        if ((have.get(`${account}:${t.id}`) ?? 0) >= (t.count ?? 1)) continue;
        fresh.push(...await absorbThread(account, t.id, targets));
      }
    }
    for (const id of uniq(fresh)) await ctx.emit?.('message.in', id, { channel: 'email' });
  }

  /** כשתיק נפתח: מה שהתקבל או נשלח בערוצים האחרים נכנס לתכתובת. תקלה בערוץ אחד לא מסתירה את השאר: מוחזרת כהערה. */
  async function absorb(a, { force = false } = {}) {
    const notes = [];
    try { await absorbPhones(a); } catch (error) { console.error('admissions: absorb phones', error.message); notes.push('הודעות הוואטסאפ וה־SMS לא נטענו במלואן'); }
    try {
      let timer;
      const late = new Promise(resolve => { timer = setTimeout(() => resolve('late'), 6000); });
      const done = absorbMail(a, { force }).then(() => 'ok');
      done.catch(() => {});
      if (await Promise.race([done, late]) === 'late') notes.push('המיילים עדיין נטענים. כדאי לרענן בעוד רגע.');
      clearTimeout(timer);
    } catch (error) { console.error('admissions: absorb mail', error.message); notes.push(`המיילים לא נטענו: ${String(error.message ?? '').slice(0, 120)}`); }
    return notes;
  }

  /** הודעת וואטסאפ ש־Meta דיווחה אחר כך שלא נמסרה: מסומנת כנכשלה, ואם הייתה תשובה, המועמד חוזר ל"ממתין לתשובה" */
  async function syncWhatsAppFailures() {
    const rows = (await db.query(`UPDATE adm_messages m SET status = 'failed', error = COALESCE(w.error, 'ההודעה לא נמסרה בוואטסאפ') FROM wa_messages w
      WHERE m.channel = 'whatsapp' AND m.direction = 'out' AND m.status = 'sent' AND m.external_ref IS NOT NULL AND w.direction = 'out' AND w.status = 'failed'
        AND w.wa_id = split_part(m.external_ref, '#', 1) RETURNING m.id, m.applicant_id, m.at, m.batch_id, m.error, m.address`)).rows;
    for (const r of rows) {
      await db.tx(async q => {
        await logEvent(q, r.applicant_id, 'message.failed', { channel: 'whatsapp', address: r.address, error: r.error, messageId: Number(r.id), late: true }, { actor: 'system' });
        if (!isAnswer(r.batch_id)) return;
        const last = (await q.query("SELECT id, at FROM adm_messages WHERE applicant_id = $1 AND direction = 'in' AND at < $2 ORDER BY at DESC, id DESC LIMIT 1", [r.applicant_id, r.at])).rows[0];
        if (!last) return;
        const later = (await q.query("SELECT 1 FROM adm_messages WHERE applicant_id = $1 AND direction = 'out' AND status = 'sent' AND channel <> 'note' AND at > $2 AND (batch_id IS NULL OR batch_id LIKE 'a:%') LIMIT 1", [r.applicant_id, last.at])).rows.length;
        if (later) return;
        await q.query('UPDATE adm_messages SET handled_at = NULL, handled_by = NULL WHERE id = $1', [last.id]);
        await q.query('UPDATE adm_applicants SET waiting_since = COALESCE(waiting_since, $2::timestamptz), updated_at = now() WHERE id = $1', [r.applicant_id, last.at]);
      });
    }
  }
  /** הודעה שנשארה "בשליחה" יותר מרבע שעה (השרת נעצר באמצע): מסומנת כנכשלה, כדי שלא תיראה כאילו היא בדרך */
  const reconcileStuck = () => db.query(`UPDATE adm_messages SET status = 'failed', error = 'השליחה נקטעה באמצע. לא ברור אם ההודעה יצאה: כדאי לבדוק לפני ששולחים שוב.'
    WHERE direction = 'out' AND status = 'queued' AND at < $1`, [new Date(now().getTime() - 15 * 60_000)]);

  // ===== סריקת תיבת המייל ברקע (רק בשרת האמיתי) =====
  async function sweepMailbox() {
    const accounts = await mailAccounts();
    if (!accounts.length) return 0;
    const settings = await admSettings(db);
    const rows = (await db.query('SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL', [settings.season])).rows.map(applicantOut);
    const targets = new Map();
    for (const a of rows) for (const c of contactsOf(a)) { if (c.kind !== 'email') continue; if (!targets.has(c.value)) targets.set(c.value, []); targets.get(c.value).push(a); }
    if (!targets.size) return 0;
    const state = await getSetting(db, SWEEP_KEY, {});
    let found = 0;
    for (const account of accounts) {
      const started = now();
      const since = state?.[account] ? Math.floor(new Date(state[account]).getTime() / 1000) - 600 : null;
      let token; let pages = 0;
      do {
        const list = await ctx.mail.listThreads(account, { q: since ? `after:${since}` : 'newer_than:3d', label: 'ALL', max: 50, pageToken: token });
        for (const t of list.threads ?? []) {
          if (!(t.participants ?? []).some(p => targets.has(normEmail(p.email)))) continue;
          const fresh = await absorbThread(account, t.id, targets).catch(error => { console.error('admissions: mail thread', error.message); return []; });
          found += fresh.length;
          for (const id of fresh) await ctx.emit?.('message.in', id, { channel: 'email' });
        }
        token = list.nextPageToken ?? null; pages++;
      } while (token && pages < 6);
      state[account] = started.toISOString();
    }
    await putSetting(db, SWEEP_KEY, state);
    return found;
  }

  // ===== המשימה היומית: מי ממתין יותר מדי =====
  const localDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  const localHour = d => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(d));
  const daysWord = n => (n === 1 ? 'יום' : n === 2 ? 'יומיים' : `${n} ימים`);
  /** אנשי הצוות שרואים את קבלת התלמידים (לשיוך אחראי), ומי מהם מנהל אותה */
  let staffCache = { at: 0, list: [] };
  async function admStaff({ fresh = false } = {}) {
    if (!fresh && Date.now() - staffCache.at < 30_000) return staffCache.list;
    const rows = (await db.query('SELECT id, display_name FROM users WHERE is_active AND deleted_at IS NULL ORDER BY display_name')).rows;
    const out = [];
    for (const u of rows) {
      const p = await loadPrincipal(db, u.id);
      if (p && admCan(p, 'view')) out.push({ id: u.id, name: u.display_name, manage: admCan(p, 'manage'), principal: p });
    }
    staffCache = { at: Date.now(), list: out };
    return out;
  }
  /**
   * פעם ביום: לכל אחראי משימה אחת עם המועמדים שלו שממתינים לתשובה יותר מ־slaDays. מועמד בלי אחראי: למנהלי הקבלה (או למי שנקבע בהגדרות).
   * משימה פתוחה מאתמול מתעדכנת (לא נוצרת חדשה), ומשימה שכבר אין לה מועמדים נסגרת.
   */
  async function slaRun({ force = false } = {}) {
    const settings = await admSettings(db);
    if (!settings.slaRemind || !ctx.reminders?.save) return { ran: false, reason: 'off' };
    const today = localDay(now());
    const state = await getSetting(db, SLA_KEY, {});
    if (!force && state?.day === today) return { ran: false, reason: 'done-today' };
    const cfg = await config();
    const days = Math.max(1, Number(settings.slaDays) || 2);
    const late = (await db.query(`SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL AND waiting_since IS NOT NULL AND waiting_since <= $2 ORDER BY waiting_since`,
      [settings.season, new Date(now().getTime() - days * DAY)])).rows.map(applicantOut);
    const staff = await admStaff({ fresh: true });
    const byId = new Map(staff.map(s => [s.id, s]));
    const fallback = (cfg.slaUsers ?? []).filter(id => byId.has(id));
    const managers = fallback.length ? fallback : staff.filter(s => s.manage).map(s => s.id);
    const lists = new Map();
    for (const a of late) for (const uid of (a.assignedTo && byId.has(a.assignedTo) ? [a.assignedTo] : managers)) { if (!lists.has(uid)) lists.set(uid, []); lists.get(uid).push(a); }
    const tasks = { ...(state?.tasks ?? {}) };
    const openTask = async id => (id ? (await db.query("SELECT id FROM reminders WHERE id = $1 AND status IN ('open', 'doing')", [id])).rows[0] : null);
    for (const [uid, list] of lists) {
      const me = byId.get(uid).principal;
      const title = list.length === 1 ? `קבלת תלמידים: ${applicantName(list[0])} ממתין לתשובה כבר ${daysWord(Math.floor((now() - new Date(list[0].waitingSince)) / DAY))}`
        : `קבלת תלמידים: ${list.length} מועמדים ממתינים לתשובה יותר מ${daysWord(days)}`;
      const note = list.map(a => `${applicantName(a)} (${daysWord(Math.max(1, Math.floor((now() - new Date(a.waitingSince)) / DAY)))})`).join(' · ').slice(0, 990);
      const prev = await openTask(tasks[uid]);
      try {
        const r = await ctx.reminders.save(me, { ...(prev ? { id: Number(prev.id) } : {}), kind: 'task', title, note, dueAt: now().toISOString(),
          context: { type: 'link', path: '/admissions/messages?tab=waiting&who=mine', label: 'ממתינים לתשובה שלנו' } });
        tasks[uid] = r.id;
      } catch (error) { console.error('admissions: waiting task', uid, error.message); }
    }
    for (const [uid, id] of Object.entries(tasks)) {
      if (lists.has(uid)) continue;
      const prev = await openTask(id);
      if (prev && byId.has(uid) && ctx.reminders.setStatus) await ctx.reminders.setStatus(byId.get(uid).principal, Number(prev.id), 'done').catch(() => {});
      delete tasks[uid];
    }
    await putSetting(db, SLA_KEY, { day: today, tasks });
    await ctx.reminders.fireDue?.().catch(() => {});
    return { ran: true, users: lists.size, applicants: late.length };
  }

  // ===== שליחה אוטומטית של תבנית כשאירוע קורה =====
  async function onEvent(kind, applicantId, data = {}) {
    const trigger = triggerOf(kind, data);
    if (!trigger || !applicantId) return;
    const templates = (await db.query('SELECT * FROM adm_templates WHERE trigger = $1 AND auto AND active ORDER BY sort, id', [trigger])).rows;
    for (const tpl of templates) {
      // פעם אחת למועמד לכל אירוע (בקשת השלמה: פעם אחת לכל בקשה)
      const batchId = trigger === 'request' && data?.id ? `auto:request:${data.id}:${tpl.id}` : `auto:${trigger}:${tpl.id}`;
      if ((await db.query('SELECT 1 FROM adm_messages WHERE applicant_id = $1 AND batch_id = $2 LIMIT 1', [applicantId, batchId])).rows.length) continue;
      const channels = (tpl.channels ?? []).filter(ch => CHANNELS.includes(ch));
      try {
        await sendMany(null, { ids: [applicantId], channel: channels.length === 1 ? channels[0] : 'auto', to: 'reach', templateId: tpl.id, batchId }, { auto: true, wait: true });
      } catch (error) {
        if (!error.status || error.status >= 500) throw error;
        // נוסח שאי אפשר לשלוח (מקום שלא מולא, שדה לא מוכר): נרשם בתקלות, והאירוע עצמו ממשיך
        recordFault(db, { kind: 'admissions', severity: 'warn', summary: `קבלת תלמידים: התבנית האוטומטית "${tpl.title}" לא נשלחה`, details: { applicantId, trigger, message: String(error.message).slice(0, 300) } }).catch(() => {});
      }
    }
  }

  // ===== התכתובת של מועמד אחד =====
  async function threadOf(me, a, { force = false } = {}) {
    const notes = await absorb(a, { force });
    await syncWhatsAppFailures().catch(error => console.error('admissions: wa sync', error.message));
    const fresh = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [a.id])).rows[0]);
    const rows = (await db.query(`SELECT m.*, u.display_name AS by_name, w.status AS wa_status, t.title AS template_title FROM adm_messages m
      LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN adm_templates t ON t.id = m.template_id
      LEFT JOIN wa_messages w ON m.channel = 'whatsapp' AND m.direction = 'out' AND m.external_ref IS NOT NULL AND w.wa_id = split_part(m.external_ref, '#', 1)
      WHERE m.applicant_id = $1 ORDER BY m.at, m.id`, [a.id])).rows;
    const env = await loadEnv([fresh]);
    const contacts = contactsOf(fresh, env.verified.get(fresh.id));
    const whoByAddress = address => {
      if (!address) return null;
      const kind = String(address).includes('@') ? 'email' : 'phone';
      const key = kind === 'email' ? normEmail(address) : phoneTail(address);
      const c = contacts.find(x => x.kind === kind && x.key === key);
      return c ? whoOf(c) : 'unknown';
    };
    const items = rows.map(m => {
      const mail = m.channel === 'email' ? /^([\w-]+):([^/]+)\/(.+)$/.exec(refId(m.external_ref)) : null;
      const auto = m.direction === 'out' && !m.sent_by && String(m.batch_id ?? '').startsWith('auto:');
      return { id: Number(m.id), at: m.at, direction: m.direction, channel: m.channel, address: m.address ?? null,
        who: m.channel === 'note' ? 'note' : m.direction === 'out' ? 'us' : m.channel === 'site' ? 'student' : whoByAddress(m.address),
        to: m.direction === 'out' && m.channel !== 'note' ? whoByAddress(m.address) : null,
        by: m.direction === 'out' ? (m.by_name ?? (auto ? 'נשלח אוטומטית' : m.batch_id ? null : 'נשלח ממסך אחר')) : null,
        subject: m.subject ?? null, body: m.body, status: m.status, error: m.error ?? null, delivery: m.status === 'sent' && ['delivered', 'read'].includes(m.wa_status) ? m.wa_status : null,
        handled: m.direction === 'in' ? !!m.handled_at : null, template: m.template_title ?? null, auto,
        link: mail ? `/mail?account=${encodeURIComponent(mail[1])}&label=ALL&thread=${encodeURIComponent(mail[2])}` : null };
    });
    const options = contacts.map(c => {
      const who = whoOf(c);
      const o = { kind: c.kind, value: c.value, who, whoLabel: WHO_LABEL[who], verified: c.verified };
      if (c.kind === 'email') o.email = { ok: !!env.box || !!ctx.transports?.email };
      else { o.sms = smsState(c.value); o.whatsapp = waState(c.value, env); }
      return o;
    });
    const lastIn = [...rows].reverse().find(m => m.direction === 'in');
    // לכל כתובת מייל שממנה הגיע מכתב: הנושא שתשובה אליו נכנסת לאותו שרשור
    const replies = [];
    for (const c of contacts) {
      if (c.kind !== 'email') continue;
      const r = await replyThread(a.id, c.value, '').catch(() => null);
      if (r) replies.push({ address: c.value, subject: r.subject });
    }
    return { applicant: brief(fresh), items, waitingSince: fresh.waitingSince, lastInAt: fresh.lastInAt, lastOutAt: fresh.lastOutAt, contacts: options, channels: envOut(env),
      replies,
      last: lastIn ? { channel: lastIn.channel, address: lastIn.address ?? null } : null,
      slaDays: env.settings.slaDays, notes, can: { send: admCan(me, 'manage') } };
  }

  const needId = (url, name = 'id') => { const v = url?.searchParams?.get(name); if (!v) throw fail(400, 'חסר מזהה'); if (v.length > 80) throw fail(400, 'מזהה לא תקין'); return v; };
  async function applicantById(id) {
    const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
    if (!a) throw fail(404, 'המועמד לא נמצא');
    return a;
  }
  async function markHandled(me, applicantId, { messageId = null } = {}) {
    const at = now();
    return db.tx(async q => {
      const marked = (await q.query(`UPDATE adm_messages SET handled_at = $2, handled_by = $3 WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL${messageId ? ' AND id = $4' : ''} RETURNING id, external_ref`,
        messageId ? [applicantId, at, me.id, messageId] : [applicantId, at, me.id])).rows;
      const done = marked.length;
      // אותה הודעה (ממספר או ממייל משותף) רשומה גם אצל אח: היא נסגרת גם שם
      const refs = uniq(marked.map(r => (r.external_ref ? refId(r.external_ref) : null)));
      if (refs.length) {
        await rewait(q, (await q.query(`UPDATE adm_messages SET handled_at = $2, handled_by = $3 WHERE direction = 'in' AND handled_at IS NULL AND applicant_id <> $1 AND external_ref IS NOT NULL
          AND split_part(external_ref, '#', 1) = ANY($4) RETURNING applicant_id`, [applicantId, at, me.id, refs])).rows.map(r => r.applicant_id));
      }
      const left = messageId ? (await q.query("SELECT min(at) AS at FROM adm_messages WHERE applicant_id = $1 AND direction = 'in' AND handled_at IS NULL", [applicantId])).rows[0]?.at ?? null : null;
      const before = (await q.query('SELECT waiting_since FROM adm_applicants WHERE id = $1 FOR UPDATE', [applicantId])).rows[0]?.waiting_since ?? null;
      await q.query('UPDATE adm_applicants SET waiting_since = $2, updated_at = now() WHERE id = $1', [applicantId, left]);
      if (before && !left) await logEvent(q, applicantId, 'message.handled', { since: before }, { userId: me.id });
      // NB: the key must not be `handled` — the server reserves a truthy top-level `handled` on a route result to mean "the route wrote the response itself" (server.mjs), which would swallow the reply and hang the request.
      return { ok: true, marked: done, waitingSince: left, was: before };
    });
  }

  const routes = {
    // התכתובת של מועמד: כל הערוצים בשרשור אחד, מהישן לחדש
    'GET /api/admissions/thread': async ({ me, url }) => {
      needAdm(me, 'view');
      const a = await applicantById(needId(url));
      return threadOf(me, a, { force: url.searchParams.get('fresh') === '1' });
    },

    // ממתינים לתשובה שלנו: הארוך ביותר ראשון
    'GET /api/admissions/message/waiting': async ({ me, url }) => {
      needAdm(me, 'view');
      const settings = await admSettings(db);
      await syncWhatsAppFailures().catch(() => {});
      const rows = (await db.query(`SELECT a.*, m.id AS m_id, m.channel AS m_channel, m.body AS m_body, m.subject AS m_subject, m.at AS m_at, m.address AS m_address,
          (SELECT count(*)::int FROM adm_messages x WHERE x.applicant_id = a.id AND x.direction = 'in' AND x.handled_at IS NULL) AS open_count
        FROM adm_applicants a LEFT JOIN LATERAL (SELECT * FROM adm_messages x WHERE x.applicant_id = a.id AND x.direction = 'in' ORDER BY (x.handled_at IS NULL) DESC, x.at DESC, x.id DESC LIMIT 1) m ON true
        WHERE a.waiting_since IS NOT NULL AND a.merged_into IS NULL AND a.season = $1 ORDER BY a.waiting_since, a.no`, [settings.season])).rows;
      const at = now().getTime();
      const sla = Math.max(1, Number(settings.slaDays) || 2);
      const staff = (await admStaff()).map(s => ({ id: s.id, name: s.name }));
      const all = rows.map(r => {
        const a = applicantOut(r);
        const contacts = contactsOf(a);
        const c = r.m_address ? contacts.find(x => (x.kind === 'email' ? x.key === normEmail(r.m_address) : x.key === phoneTail(r.m_address))) : null;
        const days = (at - new Date(a.waitingSince).getTime()) / DAY;
        return { ...brief(a), grade: a.grade ?? null, missing: a.missing, days: Math.floor(days), hours: Math.floor(days * 24), tone: days >= sla ? 'late' : days >= Math.min(1, sla / 2) ? 'warn' : 'fresh',
          open: r.open_count,
          last: r.m_id ? { id: Number(r.m_id), channel: r.m_channel, at: r.m_at, subject: r.m_subject ?? null, text: String(r.m_body ?? '').slice(0, 400), address: r.m_address ?? null,
            who: r.m_channel === 'site' ? 'student' : c ? whoOf(c) : 'unknown' } : null };
      });
      const counts = { total: all.length, late: all.filter(x => x.tone === 'late').length, mine: all.filter(x => x.assignedTo === me.id).length, unassigned: all.filter(x => !x.assignedTo).length };
      const who = url.searchParams.get('who') ?? '';
      const q = clean(url.searchParams.get('q'), 60).toLowerCase();
      let list = all;
      if (who === 'mine') list = list.filter(x => x.assignedTo === me.id);
      else if (who === 'none') list = list.filter(x => !x.assignedTo);
      else if (who) list = list.filter(x => x.assignedTo === who);
      if (url.searchParams.get('late') === '1') list = list.filter(x => x.tone === 'late');
      if (q) list = list.filter(x => `${x.name} ${x.firstName} ${x.lastName} ${x.no} ${x.yeshiva ?? ''}`.toLowerCase().includes(q));
      const failed = (await db.query("SELECT count(*)::int AS n FROM adm_messages WHERE direction = 'out' AND status = 'failed'")).rows[0].n;
      return { rows: list, counts, failed, staff, slaDays: sla, remind: !!settings.slaRemind, me: me.id };
    },

    // היוצאות: מה נשלח, מה נכשל ולמה
    'GET /api/admissions/message/outbox': async ({ me, url }) => {
      needAdm(me, 'view');
      await reconcileStuck().catch(() => {});
      await syncWhatsAppFailures().catch(() => {});
      const status = url.searchParams.get('status') ?? 'all';
      if (!['all', 'failed', 'queued', 'sent'].includes(status)) throw fail(400, 'מצב לא מוכר');
      const batch = url.searchParams.get('batch');
      if (batch && !/^[\w-]{8,64}$/.test(batch)) throw fail(400, 'מזהה שליחה לא תקין');
      const where = ["m.direction = 'out'", "m.channel <> 'note'"];
      const vals = [];
      if (status !== 'all') { vals.push(status); where.push(`m.status = $${vals.length}`); }
      if (batch) { vals.push([`a:${batch}`, `b:${batch}`]); where.push(`m.batch_id = ANY($${vals.length})`); }
      const rows = (await db.query(`SELECT m.id, m.applicant_id, m.channel, m.address, m.subject, m.body, m.status, m.error, m.at, m.batch_id, m.sent_by, u.display_name AS by_name, t.title AS template_title,
          a.first_name, a.last_name, a.no FROM adm_messages m LEFT JOIN adm_applicants a ON a.id = m.applicant_id LEFT JOIN users u ON u.id = m.sent_by LEFT JOIN adm_templates t ON t.id = m.template_id
        WHERE ${where.join(' AND ')} ORDER BY m.at DESC, m.id DESC LIMIT 300`, vals)).rows;
      const c = (await db.query(`SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status = 'queued')::int AS queued,
        count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*)::int AS total FROM adm_messages WHERE direction = 'out' AND channel <> 'note'`)).rows[0];
      return { counts: c, rows: rows.map(m => ({ id: Number(m.id), applicantId: m.applicant_id, name: applicantName({ firstName: m.first_name, lastName: m.last_name }), no: m.no, channel: m.channel, address: m.address,
        subject: m.subject ?? null, text: String(m.body ?? '').slice(0, 300), status: m.status, error: m.error ?? null, at: m.at, template: m.template_title ?? null,
        by: m.by_name ?? (String(m.batch_id ?? '').startsWith('auto:') ? 'נשלח אוטומטית' : m.batch_id ? null : 'נשלח ממסך אחר'), uncertain: /לא ברור אם/.test(m.error ?? ''),
        batch: /^[ab]:/.test(m.batch_id ?? '') ? String(m.batch_id).slice(2) : null })) };
    },

    // מצב של שליחה לרבים שממשיכה ברקע
    'GET /api/admissions/message/batch': async ({ me, url }) => {
      needAdm(me, 'view');
      const id = needId(url);
      if (!/^[\w-]{8,64}$/.test(id)) throw fail(400, 'מזהה שליחה לא תקין');
      const out = await batchStatus([`a:${id}`, `b:${id}`]);
      if (!out.total) throw fail(404, 'השליחה לא נמצאה');
      return { batchId: id, ...out };
    },

    // חיפוש קל של מועמדים, לבחירת נמענים ולדוגמה בתצוגה מקדימה של תבנית
    'GET /api/admissions/message/people': async ({ me, url }) => {
      needAdm(me, 'view');
      const settings = await admSettings(db);
      const ids = (url.searchParams.get('ids') ?? '').split(',').map(s => s.trim()).filter(Boolean).slice(0, MAX_IDS);
      if (ids.length) return { rows: (await applicantsByIds(ids)).map(brief) };
      const words = clean(url.searchParams.get('q'), 60).split(/\s+/).filter(Boolean).slice(0, 4);
      const where = ['merged_into IS NULL', 'season = $1'];
      const vals = [settings.season];
      for (const w of words) {
        vals.push(`%${w.replace(/[%_\\]/g, '')}%`);
        const n = vals.length;
        const digits = w.replace(/\D/g, '');
        let extra = '';
        // מילה של ספרות: מספר פנייה, או חלק ממספר טלפון
        if (digits.length >= 3 && /^[\d+\-()]+$/.test(w)) { vals.push(digits); extra = ` OR no::text = $${vals.length} OR array_to_string(phones, ' ') LIKE '%' || $${vals.length} || '%'`; }
        where.push(`(first_name ILIKE $${n} OR last_name ILIKE $${n} OR nickname ILIKE $${n} OR yeshiva ILIKE $${n} OR array_to_string(emails, ' ') ILIKE $${n}${extra})`);
      }
      const rows = (await db.query(`SELECT * FROM adm_applicants WHERE ${where.join(' AND ')} ORDER BY ${words.length ? 'last_name, first_name' : 'created_at DESC'} LIMIT 20`, vals)).rows;
      return { rows: rows.map(r => brief(applicantOut(r))) };
    },

    // מה מחובר, ומה נבחר (התבנית שעוטפת הודעת וואטסאפ מחוץ לחלון 24 השעות)
    'GET /api/admissions/message/config': async ({ me }) => {
      needAdm(me, 'view');
      const cfg = await config();
      const client = ctx.whatsapp?.() ?? null;
      const list = (await waTemplates(client)).map(t => ({ name: t.name, language: t.language ?? 'he', body: t.body ?? '', params: Number(t.params), usable: [1, 2].includes(Number(t.params)) }));
      const box = await mailbox(cfg);
      const staff = (await admStaff()).map(s => ({ id: s.id, name: s.name, manage: s.manage }));
      return { whatsapp: { connected: !!client, template: cfg.waTemplate, templates: list, usable: !!(await approvedTemplate(client, cfg.waTemplate)) },
        sms: { configured: !!ctx.transports?.sms, israel: smsIsrael() }, email: { mailbox: box?.address ?? null, configured: !!box || !!ctx.transports?.email },
        slaUsers: cfg.slaUsers ?? [], staff, ai: !!ctx.ai };
    },
    'POST /api/admissions/message/config': async ({ me, body }) => {
      needAdm(me, 'manage');
      const patch = {};
      if (body?.waTemplate !== undefined) {
        const t = body.waTemplate;
        if (t === null) patch.waTemplate = null;
        else if (t && typeof t.name === 'string' && /^[a-z0-9_]{1,80}$/.test(t.name)) patch.waTemplate = { name: t.name, language: typeof t.language === 'string' && /^[a-zA-Z_]{2,10}$/.test(t.language) ? t.language : 'he' };
        else throw fail(400, 'תבנית וואטסאפ לא תקינה');
        if (patch.waTemplate && !(await approvedTemplate(ctx.whatsapp?.() ?? null, patch.waTemplate))) throw fail(400, 'אפשר לבחור רק תבנית מאושרת עם משתנה אחד (הטקסט) או שניים (שם וטקסט)');
      }
      if (body?.slaUsers !== undefined) {
        if (!Array.isArray(body.slaUsers) || body.slaUsers.some(x => typeof x !== 'string')) throw fail(400, 'רשימת אחראים לא תקינה');
        const staff = new Set((await admStaff()).map(s => s.id));
        patch.slaUsers = uniq(body.slaUsers).filter(id => staff.has(id)).slice(0, 20);
      }
      if (!Object.keys(patch).length) throw fail(400, 'לא נשלחה הגדרה');
      const before = await config();
      const next = await saveConfig(patch);
      await admAudit(db, me, 'message.config', CONFIG_KEY, patch, { waTemplate: before.waTemplate, slaUsers: before.slaUsers });
      return { ok: true, waTemplate: next.waTemplate, slaUsers: next.slaUsers };
    },

    // לפני שליחה: לכל מועמד לאן ההודעה תלך, באיזה ערוץ, מה ייכתב, ומי מדולג ולמה. לא שולח ולא רושם דבר.
    'POST /api/admissions/message/preview': async ({ me, body }) => {
      needAdm(me, 'manage');
      const { r, rows, env, problems } = await preview(body);
      return { rows, counts: countRows(rows), problems, canSend: !problems.length && rows.some(x => x.deliveries.length), channel: r.channel, to: r.to, subject: r.subject, body: r.body, templateId: r.tpl?.id ?? null,
        channels: envOut(env) };
    },

    // שליחה. batchId: מזהה שהמסך יוצר פעם אחת; בקשה שחוזרת עם אותו מזהה לא שולחת שוב.
    'POST /api/admissions/message/send': async ({ me, body }) => {
      needAdm(me, 'manage');
      return sendMany(me, body ?? {});
    },

    // ניסיון חוזר להודעה שנכשלה (אותה הודעה, לאותה כתובת)
    'POST /api/admissions/message/retry': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = Array.isArray(body?.ids) ? body.ids : body?.id != null ? [body.id] : null;
      if (!ids?.length || ids.length > MAX_IDS || ids.some(x => !Number.isInteger(Number(x)) || Number(x) <= 0)) throw fail(400, 'צריך לבחור הודעות שנכשלו');
      const results = [];
      for (const id of uniq(ids.map(Number))) {
        const m = (await db.query(`UPDATE adm_messages SET status = 'queued', error = NULL, at = $2, sent_by = $3 WHERE id = $1 AND direction = 'out' AND status = 'failed' AND channel = ANY($4) RETURNING *`, [id, now(), me.id, CHANNELS])).rows[0];
        if (!m) { results.push({ id, status: 'skipped', error: 'ההודעה כבר לא במצב "נכשלה"' }); continue; }
        const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [m.applicant_id])).rows[0]);
        const onFile = a && contactsOf(a).some(c => (c.kind === 'email' ? c.key === normEmail(m.address) : c.key === phoneTail(m.address)));
        if (!onFile) {
          const error = 'הכתובת כבר לא רשומה בתיק של המועמד';
          await db.query("UPDATE adm_messages SET status = 'failed', error = $2 WHERE id = $1", [id, error]);
          results.push({ id, status: 'failed', error });
          continue;
        }
        const r = await deliver(m, { firstName: a.firstName ?? '', userId: me.id, clear: String(m.batch_id ?? '').startsWith('a:') });
        results.push({ id, applicantId: a.id, name: applicantName(a), channel: m.channel, address: m.address, ...r });
      }
      return { results, sent: results.filter(r => r.status === 'sent').length, failed: results.filter(r => r.status === 'failed').length };
    },

    // "לא דורש תשובה": מסיר את "ממתין לתשובה שלנו". id: מזהה של הודעה אחת, או של מועמד (applicantId): כל ההודעות שלו.
    'POST /api/admissions/message/handled': async ({ me, body }) => {
      needAdm(me, 'manage');
      const raw = body?.applicantId ?? body?.id;
      if (raw == null || raw === '' || (typeof raw !== 'string' && typeof raw !== 'number')) throw fail(400, 'חסר מועמד או הודעה');
      if (body?.applicantId == null && /^\d{1,15}$/.test(String(raw))) {
        const m = (await db.query("SELECT id, applicant_id FROM adm_messages WHERE id = $1 AND direction = 'in'", [Number(raw)])).rows[0];
        if (!m) throw fail(404, 'ההודעה לא נמצאה');
        return markHandled(me, m.applicant_id, { messageId: Number(m.id) });
      }
      const a = await applicantById(String(raw).slice(0, 80));
      return markHandled(me, a.id);
    },

    // סימון ידני: "ממתין לתשובה שלנו" (למשל אחרי שיחת טלפון שבה הבטחנו לחזור), וגם ביטול של "לא דורש תשובה"
    'POST /api/admissions/message/waiting': async ({ me, body }) => {
      needAdm(me, 'manage');
      if (typeof body?.applicantId !== 'string' || !body.applicantId) throw fail(400, 'חסר מועמד');
      const a = await applicantById(body.applicantId.slice(0, 80));
      let since = now();
      if (body.since != null) { since = new Date(String(body.since)); if (Number.isNaN(since.getTime()) || since > now()) throw fail(400, 'מועד לא תקין'); }
      await db.tx(async q => {
        await q.query('UPDATE adm_applicants SET waiting_since = COALESCE(waiting_since, $2::timestamptz), updated_at = now() WHERE id = $1', [a.id, since]);
        // ביטול של "לא דורש תשובה": ההודעות שהגיעו אחרי הרגע שאליו משחזרים את ההמתנה נפתחות שוב (הודעה שנענתה אישית קודם, בדיוק ברגע הזה, נשארת סגורה)
        if (body.since != null) await q.query("UPDATE adm_messages SET handled_at = NULL, handled_by = NULL WHERE applicant_id = $1 AND direction = 'in' AND handled_by = $2 AND at > $3", [a.id, me.id, since]);
        await logEvent(q, a.id, 'message.waiting', {}, { userId: me.id });
      });
      return { ok: true, waitingSince: (await applicantById(a.id)).waitingSince };
    },

    // הערה פנימית בתוך התכתובת (לא נשלחת לאיש)
    'POST /api/admissions/message/note': async ({ me, body }) => {
      needAdm(me, 'manage');
      if (typeof body?.id !== 'string' || !body.id) throw fail(400, 'חסר מועמד');
      if (body.text != null && typeof body.text !== 'string') throw fail(400, 'בקשה לא תקינה');
      const text = clean(body.text, 2000);
      if (!text) throw fail(400, 'צריך לכתוב את ההערה');
      const a = await applicantById(body.id.slice(0, 80));
      const id = await db.tx(async q => {
        const row = (await q.query("INSERT INTO adm_messages (applicant_id, direction, channel, body, status, sent_by, at) VALUES ($1,'out','note',$2,'sent',$3,$4) RETURNING id", [a.id, text, me.id, now()])).rows[0];
        await logEvent(q, a.id, 'message.note', { text: text.slice(0, 200), messageId: Number(row.id) }, { userId: me.id });
        return Number(row.id);
      });
      return { ok: true, id };
    },

    // הרצה מיידית של המשימה היומית לאחראים (אחרת היא רצה לבד פעם ביום)
    'POST /api/admissions/message/remind': async ({ me }) => {
      needAdm(me, 'manage');
      return slaRun({ force: true });
    },

    // ===== תבניות =====
    'GET /api/admissions/templates': async ({ me }) => {
      needAdm(me, 'view');
      await ensureTemplates();
      const rows = (await db.query('SELECT * FROM adm_templates ORDER BY sort, title, id')).rows;
      return { templates: rows.map(templateOut), fields: FIELDS, triggers: TRIGGERS, channels: CHANNELS.map(key => ({ key, label: CHANNEL_LABEL[key] })), audiences: AUDIENCES,
        missingDefaults: DEFAULT_TEMPLATES.filter(d => !rows.some(r => r.id === d.id)).length };
    },
    'POST /api/admissions/templates/save': async ({ me, body }) => {
      needAdm(me, 'manage');
      const b = body && typeof body === 'object' ? body : {};
      for (const k of ['id', 'title', 'trigger', 'subject', 'body']) if (b[k] != null && typeof b[k] !== 'string') throw fail(400, 'בקשה לא תקינה');
      const prev = b.id ? (await db.query('SELECT * FROM adm_templates WHERE id = $1', [b.id])).rows[0] : null;
      if (b.id && !prev) throw fail(404, 'התבנית לא נמצאה');
      const title = clean(b.title ?? prev?.title, 80);
      if (!title) throw fail(400, 'צריך לתת שם לתבנית');
      const trigger = b.trigger !== undefined ? b.trigger ?? '' : prev?.trigger ?? '';
      const trig = TRIGGERS.find(t => t.key === trigger);
      if (!trig) throw fail(400, 'שלב לא מוכר');
      const channels = b.channels !== undefined ? (Array.isArray(b.channels) ? uniq(b.channels.filter(ch => CHANNELS.includes(ch))) : null) : prev?.channels ?? ['email'];
      if (!channels?.length) throw fail(400, 'צריך לבחור לפחות ערוץ אחד שהתבנית מתאימה לו');
      const text = b.body !== undefined ? clean(b.body, MAX_BODY + 1) : prev?.body ?? '';
      const subject = (b.subject !== undefined ? clean(b.subject, 250) : prev?.subject ?? '').replace(/\n+/g, ' ');
      if (!text) throw fail(400, 'צריך לכתוב את נוסח ההודעה');
      if (text.length > MAX_BODY) throw fail(400, `הנוסח ארוך מדי (עד ${MAX_BODY} תווים)`);
      const unknown = unknownFields(`${subject}\n${text}`);
      if (unknown.length) throw fail(400, `שדה לא מוכר בנוסח: ${unknown.join(', ')}`);
      const auto = b.auto !== undefined ? b.auto === true : !!prev?.auto;
      if (auto && !trig.auto) throw fail(400, 'שליחה אוטומטית אפשרית רק לתבנית של שלב שיש לו אירוע (למשל "התקבל טופס הרישום")');
      if (auto && HOLE.test(`${subject}\n${text}`)) throw fail(400, 'בנוסח נשאר מקום למילוי בסוגריים מרובעים, ולכן אי אפשר לשלוח אותו אוטומטית');
      const active = b.active !== undefined ? b.active === true : prev?.active ?? true;
      const sort = Number.isInteger(b.sort) && b.sort >= 0 && b.sort < 100_000 ? b.sort : prev?.sort ?? 500;
      const id = prev?.id ?? `tpl-${sha256(`${title}:${Date.now()}:${Math.random()}`).slice(0, 10)}`;
      const after = { title, trigger, channels, subject, auto, active, sort };
      await db.tx(async q => {
        await q.query(`INSERT INTO adm_templates (id, title, trigger, channels, subject, body, auto, active, sort, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
          ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, trigger = EXCLUDED.trigger, channels = EXCLUDED.channels, subject = EXCLUDED.subject, body = EXCLUDED.body, auto = EXCLUDED.auto,
            active = EXCLUDED.active, sort = EXCLUDED.sort, updated_by = EXCLUDED.updated_by, updated_at = now()`, [id, title, trigger || null, channels, subject || null, text, auto, active, sort, me.id]);
        await admAudit(q, me, 'template.save', id, after, prev ? { title: prev.title, trigger: prev.trigger, channels: prev.channels, auto: prev.auto, active: prev.active } : null);
      });
      return { ok: true, id, template: templateOut((await db.query('SELECT * FROM adm_templates WHERE id = $1', [id])).rows[0]) };
    },
    'POST /api/admissions/templates/delete': async ({ me, body }) => {
      needAdm(me, 'manage');
      if (typeof body?.id !== 'string' || !body.id) throw fail(400, 'חסרה תבנית');
      const prev = (await db.query('SELECT * FROM adm_templates WHERE id = $1', [body.id])).rows[0];
      if (!prev) throw fail(404, 'התבנית לא נמצאה');
      await db.tx(async q => {
        await q.query('DELETE FROM adm_templates WHERE id = $1', [prev.id]);
        await admAudit(q, me, 'template.delete', prev.id, null, { title: prev.title, trigger: prev.trigger, body: prev.body });
      });
      return { ok: true };
    },
    // החזרת תבניות ברירת המחדל שנמחקו (מה שנערך לא נדרס)
    'POST /api/admissions/templates/defaults': async ({ me }) => {
      needAdm(me, 'manage');
      const added = await ensureTemplates({ restore: true });
      await admAudit(db, me, 'template.defaults', 'defaults', { added });
      return { ok: true, added };
    },
  };

  return {
    routes,
    onEvent,
    incoming,
    siteMessage,
    send,
    sendTo,
    /** לבדיקות ולחלקים אחרים: התצוגה המקדימה כפי שהמסך מקבל אותה */
    preview: async body => { const { rows, problems } = await preview(body); return { rows, counts: countRows(rows), problems }; },
    ensureTemplates,
    slaRun,
    sweepMailbox,
    /** כמה ממתינים לתשובה (לתגים ולסיכומים של חלקים אחרים) */
    async counts() {
      const settings = await admSettings(db);
      const r = (await db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE waiting_since <= $2)::int AS late FROM adm_applicants WHERE season = $1 AND merged_into IS NULL AND waiting_since IS NOT NULL`,
        [settings.season, new Date(now().getTime() - Math.max(1, Number(settings.slaDays) || 2) * DAY)])).rows[0];
      return { waiting: r.total, late: r.late };
    },
    /** עבודות הרקע (רק בשרת האמיתי): סריקת תיבת המייל כל כמה דקות, והמשימה היומית לאחראים */
    start() {
      if (ctx.demo) return;
      const guard = (name, fn) => () => fn().catch(error => console.error(`admissions: ${name}`, error.message));
      reconcileStuck().catch(() => {});
      setInterval(guard('mail sweep', sweepMailbox), 5 * 60_000).unref();
      setTimeout(guard('mail sweep', sweepMailbox), 45_000).unref();
      // המשימה היומית יוצאת בבוקר (אחרי 8:00 בשעון ניו יורק), פעם ביום
      setInterval(guard('waiting task', async () => { if (localHour(now()) >= 8) await slaRun(); }), 20 * 60_000).unref();
      setInterval(guard('stuck', reconcileStuck), 10 * 60_000).unref();
    },
  };
}

// ===== נתוני הדגמה =====
/**
 * נקרא מ־src/adm-seed.mjs אחרי זריעת המועמדים: תבניות ברירת המחדל, תכתובות מומצאות בכל הערוצים, כמה הודעות שנכשלו,
 * ומועמדים שממתינים לתשובה משעה ועד שנים עשר יום. בטוח לקריאה חוזרת.
 */
export async function seedDemo(db, cipher, { applicants = [], now = new Date() } = {}) {
  if ((await db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n) return;
  const cfg = (await getSetting(db, CONFIG_KEY, {})) ?? {};
  for (const [i, t] of DEFAULT_TEMPLATES.entries()) {
    await db.query('INSERT INTO adm_templates (id, title, trigger, channels, subject, body, auto, active, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8) ON CONFLICT (id) DO NOTHING',
      [t.id, t.title, t.trigger, t.channels, t.subject, t.body, t.id === 'tpl-submitted', (i + 1) * 10]);
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [CONFIG_KEY, JSON.stringify({ ...DEFAULT_CONFIG, ...cfg, seeded: true, waTemplate: cfg.waTemplate ?? { name: 'hodaa_klalit', language: 'he' } })]);

  const list = applicants.filter(a => a && !a.mergedInto);
  if (!list.length) return;
  const start = now.getTime();
  const HOUR = 3_600_000;
  const manager = (await db.query("SELECT id FROM users WHERE role = 'manager' AND is_active ORDER BY id LIMIT 1")).rows[0]?.id ?? null;
  let n = 0;
  const waIn = async (phone, text, at) => {
    const waId = `seed-adm-wa-${++n}`;
    await db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, at) VALUES ($1,'in',$2,'text',$3,$4) ON CONFLICT (wa_id) DO NOTHING", [waId, phone, cipher.encrypt(text), at]);
    return waId;
  };
  const put = async (a, m) => {
    const at = new Date(start - m.ago * HOUR);
    let ref = m.ref ?? null;
    if (m.dir === 'in' && m.ch === 'whatsapp' && m.addr) ref = await waIn(m.addr, m.text, at);
    await db.query(`INSERT INTO adm_messages (applicant_id, direction, channel, address, subject, body, status, error, template_id, batch_id, external_ref, sent_by, at, handled_at, handled_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [a.id, m.dir, m.ch, m.addr ?? null, m.subject ?? null, m.text, m.status ?? (m.dir === 'in' ? 'received' : 'sent'), m.error ?? null, m.tpl ?? null,
      m.dir === 'out' && m.ch !== 'note' ? (m.auto ? `auto:submitted:${m.tpl}` : `${m.bulk ? 'b' : 'a'}:seed-${a.no}-${++n}`) : null, ref ? `${ref}#${a.id}` : null,
      m.dir === 'out' && !m.auto ? manager : null, at, m.dir === 'in' && !m.open ? at : null, m.dir === 'in' && !m.open ? manager : null]);
    return at;
  };
  const first = a => a.firstName || 'התלמיד';
  const mailOf = a => a.email ?? a.fatherEmail ?? a.motherEmail ?? null;
  const QUESTIONS = [
    ['whatsapp', 'שלום, רציתי לשאול אם ההמלצה מהישיבה שלי כבר הגיעה אליכם. תודה רבה'],
    ['email', 'שלום וברכה,\nמילאתי את טופס הרישום לפני כמה ימים ולא קיבלתי אישור. האם הטופס התקבל?\nתודה'],
    ['site', 'האם אפשר לעדכן את מספר הטלפון שכתבתי בטופס? כתבתי בטעות מספר ישן.'],
    ['sms', 'Hello, when will I get an answer about my application? Thank you'],
    ['email', 'לכבוד הנהלת הישיבה,\nבננו מבקש לדעת עד מתי אפשר להשלים את התמונה שחסרה בתיק.\nבברכה, האב'],
    ['whatsapp', 'קיבלתי הודעה שחסרה לי תמונה אבל כבר העליתי אותה. אפשר לבדוק?'],
    ['site', 'ראש הישיבה שלי אמר שמילא את ההמלצה בשבוע שעבר. אצלי באזור האישי עדיין כתוב שהיא חסרה.'],
    ['email', 'שלום,\nאני אמור להגיע רק שבוע אחרי תחילת הזמן בגלל חתונה במשפחה. האם זה בסדר?\nתודה רבה'],
    ['whatsapp', 'שלום, האם צריך להירשם גם באתר של המשרד הגשמי או שזה נעשה אוטומטית?'],
    ['email', 'שלום וברכה,\nרציתי לברר מה כוללים התנאים שנכתבו לי, ומתי צריך לחתום עליהם.\nתודה'],
  ];
  const addrFor = (a, ch) => (ch === 'email' ? mailOf(a) : ch === 'site' ? null : a.phone ?? a.fatherPhone ?? a.motherPhone ?? null);
  // מי שסומן "ממתין" בזריעת המועמדים: ההודעה שהוא ממתין עליה, ולפניה התכתבות קצרה
  const waiting = list.filter(a => a.waitingSince);
  // עוד ממתינים, כדי שהתור יכסה משעה ועד שנים עשר יום
  const extra = [1, 3, 9, 20, 44, 96, 150, 230, 288];
  const others = list.filter(a => !a.waitingSince && !a.studentId && (a.phone || mailOf(a)));
  for (const [i, hours] of extra.entries()) {
    const a = others[i * 3];
    if (!a) break;
    const since = new Date(start - hours * HOUR);
    await db.query('UPDATE adm_applicants SET waiting_since = $2, last_in_at = $2 WHERE id = $1', [a.id, since]);
    waiting.push({ ...a, waitingSince: since.toISOString() });
  }
  for (const [i, a] of waiting.entries()) {
    let [ch, text] = QUESTIONS[i % QUESTIONS.length];
    let addr = addrFor(a, ch);
    if (ch !== 'site' && !addr) { ch = 'site'; addr = null; }
    if (ch === 'sms' && !/^\+1/.test(addr ?? '')) { ch = 'whatsapp'; text = QUESTIONS[0][1]; }
    const ago = Math.max(0.2, (start - new Date(a.waitingSince).getTime()) / HOUR);
    const mail = mailOf(a);
    if (mail) await put(a, { dir: 'out', ch: 'email', addr: mail, subject: 'טופס הרישום שלך התקבל', text: `${first(a)} שלום וברכה,\n\nטופס הרישום שלך התקבל אצלנו. מספר הפנייה שלך: ${a.no}.\n\nבברכה,\nהנהלת הישיבה`, ago: ago + 30 + i, tpl: 'tpl-submitted', auto: true });
    if (i % 3 === 0 && a.phone) {
      await put(a, { dir: 'in', ch: 'whatsapp', addr: a.phone, text: 'שלום, מתי צריך להגיע לישיבה?', ago: ago + 20 });
      await put(a, { dir: 'out', ch: 'whatsapp', addr: a.phone, text: `שלום ${first(a)}, מועד ההגעה יישלח לכל מי שהתקבל. בהצלחה.`, ago: ago + 19 });
    }
    await put(a, { dir: 'in', ch, addr, subject: ch === 'email' ? 'שאלה לגבי הרישום' : null, text, ago, open: true, ref: ch === 'sms' ? `sms:seed-${a.no}` : ch === 'email' ? `hanhala:seed-t${a.no}/seed-m${a.no}` : null });
    if (i % 4 === 1) await put(a, { dir: 'out', ch: 'note', text: 'דיברתי עם ראש הישיבה שלו בטלפון. מחכים לתשובה ממנו לפני שעונים.', ago: Math.max(0.1, ago - 0.5) });
  }
  // תכתובות שנענו, בכל הערוצים
  const answered = list.filter(a => !waiting.some(w => w.id === a.id) && (a.phone || mailOf(a))).slice(0, 14);
  for (const [i, a] of answered.entries()) {
    const mail = mailOf(a);
    const base = 60 + i * 9;
    if (mail) {
      await put(a, { dir: 'out', ch: 'email', addr: mail, subject: 'טופס הרישום שלך התקבל', text: `${first(a)} שלום וברכה,\n\nטופס הרישום שלך התקבל אצלנו. מספר הפנייה שלך: ${a.no}.\n\nבברכה,\nהנהלת הישיבה`, ago: base + 40, tpl: 'tpl-submitted', auto: true });
      if (i % 2 === 0) {
        await put(a, { dir: 'in', ch: 'email', addr: mail, subject: 'Re: טופס הרישום שלך התקבל', text: 'תודה רבה. האם צריך לשלוח משהו נוסף?', ago: base + 30, ref: `hanhala:seed-ta${a.no}/seed-ma${a.no}` });
        await put(a, { dir: 'out', ch: 'email', addr: mail, subject: 'Re: טופס הרישום שלך התקבל', text: `${first(a)} שלום,\n\nכרגע לא חסר דבר מצדך. אנחנו ממתינים להמלצה מהישיבה.\n\nבברכה,\nהנהלת הישיבה`, ago: base + 26 });
      }
    }
    if (a.phone && i % 3 === 1) {
      await put(a, { dir: 'in', ch: 'whatsapp', addr: a.phone, text: 'שלום, רציתי לוודא שקיבלתם את התמונה ששלחתי', ago: base + 12 });
      await put(a, { dir: 'out', ch: 'whatsapp', addr: a.phone, text: 'התמונה התקבלה ונמצאת בתיק שלך. תודה.', ago: base + 11 });
    }
    if (a.phone && i % 3 === 2) await put(a, { dir: 'out', ch: 'sms', addr: a.phone, text: `${first(a)} שלום, חסרה בתיק שלך המלצה מראש הישיבה. נא לפנות להנהלת הישיבה שלך.`, ago: base + 5, tpl: 'tpl-no-recommendation', bulk: true });
  }
  // כמה הודעות שנכשלו, עם הסיבה
  const FAILS = [
    ['whatsapp', 'המספר לא רשום בוואטסאפ'],
    ['email', 'הכתובת לא קיימת (550 5.1.1 The email account that you tried to reach does not exist)'],
    ['sms', 'שליחת SMS למספר ישראלי נכשלה: המספר לא תקין אצל הספק'],
    ['whatsapp', 'לא ברור אם ההודעה יצאה: החיבור לוואטסאפ נותק באמצע השליחה'],
  ];
  const pool = list.filter(a => !a.studentId).slice(5);
  for (const [i, [ch, error]] of FAILS.entries()) {
    const a = pool.find((x, k) => k >= i * 4 && addrFor(x, ch));
    if (!a) continue;
    await put(a, { dir: 'out', ch, addr: addrFor(a, ch), subject: ch === 'email' ? 'חסרה המלצה מראש הישיבה' : null, text: `${first(a)} שלום וברכה,\n\nטופס הרישום שלך התקבל, אך עדיין לא הגיעה אלינו המלצה מראש הישיבה שלך.\n\nבברכה,\nהנהלת הישיבה`,
      ago: 3 + i * 7, status: 'failed', error, tpl: 'tpl-no-recommendation', bulk: true });
  }
  await db.query(`UPDATE adm_applicants a SET last_in_at = GREATEST(a.last_in_at, (SELECT max(at) FROM adm_messages m WHERE m.applicant_id = a.id AND m.direction = 'in')),
    last_out_at = (SELECT max(at) FROM adm_messages m WHERE m.applicant_id = a.id AND m.direction = 'out' AND m.status = 'sent' AND m.channel <> 'note')
    WHERE EXISTS (SELECT 1 FROM adm_messages m WHERE m.applicant_id = a.id)`);
}
