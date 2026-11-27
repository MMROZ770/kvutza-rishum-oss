// קבלת תלמידים חדשים בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
//
// ההחלטה של המשתמש (20.11.2026): "כל מה שאפשרי בתוכנה צריך להיות אפשרי בג׳יפיטי וקלוד; למי שיש לו הרשאות מתאימות לתוכנה יהיו לו
// אותן הרשאות בחיבור ל־AI. בקשת אישור מראש תהיה ברירת מחדל בפעולות כתיבה, אבל אפשר לכבות אותה ממסך ההגדרות של ה־AI".
//
// איך זה בנוי:
// - כל פעולה במסכי הקבלה היא רשומה אחת בטבלה ACTIONS: הנתיב שהמסך קורא לו, ההרשאה, הקלט, ומה מוצג בכרטיס האישור.
//   כל כלי קורא לאותו נתיב (routes['METHOD /api/admissions/…']({ me, body, url })), ולכן ההרשאות, הבדיקות וההיסטוריה זהות למסך.
// - ב־MCP: כלי לכל פעולה, עם הסימונים (write / destructive / openWorld) שלפיהם Claude ו־ChatGPT שואלים את המשתמש לפני ביצוע.
// - בעוזר הפנימי: הכלים הוותיקים נשארים, ושאר הפעולות מקובצות בשלושה כלים (admission_read, propose_admission_action, admission_action_help),
//   כדי שהגדרות הכלים לא יכפילו את עלות כל שאלה לעוזר. כל כתיבה עוברת דרך propose: כרטיס אישור, או ביצוע מיד כשהאדמין כיבה את בקשת האישור
//   (src/ai.mjs). פעולות שמסומנות alwaysConfirm דורשות אישור תמיד, גם כשהבקשה כבויה.
// - תשובות לשאלות רגישות (ת״ז, דרכון, מידע רפואי, משפחה ורקע) אינן יוצאות מכאן, אלא אם האדמין הפעיל aiSensitive בהגדרות ה־AI,
//   ורק למי שמנהל את הקבלה.
// - זיהוי טופסי היכרות סרוקים נעשה ב־AI של המשתמש עצמו (קריאת כתב יד בתמונה), בלי OCR בשרת: admission_unassigned_scans,
//   admission_scan_image, admission_assign_scan.
import { randomUUID } from 'node:crypto';
import { can } from './permissions.mjs';
import { getSetting } from './store.mjs';
import { admCan } from './adm-core.mjs';
import { definitionFor } from './adm-submissions.mjs';
import { itemById } from '../public/adm-form-core.mjs';
import { GRADES, DECISIONS, TRACKS, STAGES, CONDITION_KINDS, MISSING, stageLabel, decisionLabel, trackLabel, missingLabel, applicantName } from '../public/adm-shared.mjs';

const VIEW = 'admissions.view';
const MANAGE = 'admissions.manage';
const GRADE = 'admissions.grade';
/** הרשאה לכלי: אחת מהרשימה מספיקה, בדיוק כמו admCan בנתיבים (manage כולל הכל) */
const P = { view: [VIEW, MANAGE], manage: MANAGE, grade: [GRADE, MANAGE], any: [VIEW, MANAGE, GRADE] };
/** האם למשתמש יש את ההרשאה של כלי (מחרוזת אחת או רשימה שאחת ממנה מספיקה) */
export const toolAllowed = (me, perm) => !perm || (Array.isArray(perm) ? perm.some(p => can(me, p)) : can(me, perm));

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const en = (description, values) => s(description, { enum: values });
const int = (description, minimum, maximum) => ({ type: 'integer', description, ...(minimum != null ? { minimum } : {}), ...(maximum != null ? { maximum } : {}) });
const bool = description => ({ type: 'boolean', description });
const arr = (description, items = { type: 'string' }, extra = {}) => ({ type: 'array', items, description, ...extra });
const free = description => ({ type: 'object', description });
const nul = (description, values = null) => ({ type: ['string', 'null'], description, ...(values ? { enum: [...values, null] } : {}) });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const idsOf = description => ({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 500, description });
const fail = (status, message) => Object.assign(new Error(message), { status });
const cut = (v, max) => { const t = String(v ?? ''); return t.length > max ? `${t.slice(0, max)}…` : t; };
const day = v => (v ? String(v).slice(0, 10) : undefined);
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const cap = (list, n) => (Array.isArray(list) ? list.slice(0, n) : list);

// שדות קלט משותפים. מזהה מועמד הוא תמיד אותו אובייקט, כדי שכרטיס האישור ידע להציג את שם המועמד.
const ID = s('מזהה המועמד (מ־admissions_list)');
const IDS = idsOf('מזהי המועמדים (מ־admissions_list), עד 500');
const AID = s('מזהה המועמד (מ־admissions_list)');
const SEASON = s('המחזור (ברירת מחדל: הנוכחי), למשל 5788');

const STAGE_KEYS = STAGES.map(x => x.key);
const DECISION_KEYS = DECISIONS.map(x => x.key);
const TRACK_KEYS = TRACKS.map(x => x.key);
const STAGE_HELP = STAGES.map(x => `${x.key} = ${x.label}`).join(' · ');
const DECISION_HELP = DECISIONS.map(x => `${x.key} = ${x.label}`).join(' · ');
const TRACK_HELP = TRACKS.map(x => `${x.key} = ${x.label}`).join(' · ');
const QUEUE_HELP = 'waiting (ממתינים לתשובה שלנו), no-recommendation (חסרה המלצה), no-questionnaire (אין שאלון), unverified, requests (ביקשנו השלמה), to-grade (לדרג), to-decide (להחליט), conditions (תנאים פתוחים), office-pending (לא סומנו במשרד), union-pending (לא דווחו לאיגוד), no-track, arrived-no-assembly, blocked, approved-no-student';
const CHANNELS = ['auto', 'email', 'sms', 'whatsapp'];
const AUDIENCES = ['reach', 'student', 'parents', 'all', 'verified'];
const CHANNEL_LABEL = { email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ', auto: 'הערוץ הטוב ביותר' };
// תנאי קבלה, באותם שדות כמו במסך (src/adm-pipeline.mjs): משכון עם סכום ומטבע; תנאים לחתימה באתר עם הנוסח המלא ומי חותם
const CONDITION_FIELDS = {
  kind: en(`סוג התנאי: ${CONDITION_KINDS.map(k => `${k.key} = ${k.label}`).join(' · ')}`, CONDITION_KINDS.map(k => k.key)), text: s('מהו התנאי, בכמה מילים (הכותרת)'),
  blocks: en('placement = מעכב את האישור לשיבוץ (ברירת מחדל) · none = לא מעכב', ['placement', 'none']), note: s('הערה פנימית'),
  amount: { type: ['number', 'string', 'null'], description: 'במשכון: הסכום (מספר חיובי, עד שתי ספרות אחרי הנקודה; null = בלי סכום)' }, currency: en('במשכון: המטבע: ILS = ₪ (ברירת מחדל) · USD = $', ['ILS', 'USD']),
  signer: en('מי חותם על התנאים באתר: parent = הורה (ברירת מחדל) · student = התלמיד', ['parent', 'student']), terms: s('הנוסח המלא שהמועמד חותם עליו באתר (עד 6000 תווים). בתנאי מסוג terms, ובתנאי other שסומן signable'),
  signable: bool('בתנאי מסוג other: לחתום עליו באתר (צריך גם terms)'),
};
const CONDITION = obj({ id: s('מזהה תנאי קיים (לעדכון). בלי id: תנאי חדש'), ...CONDITION_FIELDS, status: en('open = פתוח · done = מולא · waived = ויתרנו (פתיחה מחדש של תנאי שנחתם שומרת את החתימה הקודמת בהיסטוריה)', ['open', 'done', 'waived']) });
const NEW_CONDITION = obj(CONDITION_FIELDS, ['kind']);
const CURRENCY_SIGN = { ILS: '₪', USD: '$' };
const money = (amount, currency) => (amount == null ? undefined : `${CURRENCY_SIGN[currency] ?? '₪'}${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
/** פרטי התנאי לכרטיס האישור */
const conditionFields = c => [...(c?.kind ? [['סוג', CONDITION_KINDS.find(k => k.key === c.kind)?.label ?? c.kind]] : []), ...(c?.text ? [['תנאי', String(c.text)]] : []),
  ...(c?.amount != null && c.amount !== '' ? [['סכום המשכון', money(Number(String(c.amount).replace(/[,\s]/g, '')), c.currency) ?? String(c.amount)]] : []),
  ...(c?.signer ? [['חותם', c.signer === 'student' ? 'התלמיד' : 'הורה']] : []), ...(c?.signable != null ? [['חתימה באתר', c.signable ? 'כן' : 'לא']] : []),
  ...(c?.terms ? [['נוסח לחתימה', `${String(c.terms).length} תווים`]] : []), ...(c?.status ? [['מצב', { open: 'פתוח', done: 'מולא', waived: 'ויתרנו' }[c.status] ?? c.status]] : []),
  ...(c?.blocks ? [['מעכב את האישור לשיבוץ', c.blocks === 'none' ? 'לא' : 'כן']] : [])];
/** תנאי כפי שהעוזר רואה אותו: גם הסכום, מי חותם, הנוסח לחתימה, ואחרי החתימה: מי חתם, בתפקיד מה, מתי, והנוסח המדויק שנחתם */
const briefCondition = c => ({ id: c.id, kind: c.kind, text: c.text, status: c.status, blocksPlacement: c.blocks !== 'none', note: c.note || undefined, doneAt: day(c.doneAt),
  ...(c.kind === 'deposit' ? { amount: c.amount ?? undefined, currency: c.amount != null ? c.currency ?? 'ILS' : undefined, amountText: money(c.amount, c.currency) } : {}),
  ...(c.kind !== 'deposit' ? { signOnSite: c.kind === 'terms' || c.signable === true, signer: c.signer ?? 'parent', terms: c.terms || undefined } : {}),
  ...(c.signed ? { signed: { name: c.signed.name, role: c.signed.role, at: c.signed.at }, signedText: c.termsSnapshot ?? '' } : {}),
  ...(c.signedBefore?.length ? { signedBefore: c.signedBefore.map(x => ({ name: x.name, role: x.role, at: x.at })) } : {}) });
const REQUEST = obj({ text: s('מה מבקשים מהמועמד להשלים (הוא רואה את זה באזור האישי שלו באתר)'), items: arr('מזהי השאלות בטופס שמבקשים להשלים (מ־admission_get)') });
const MILESTONES = { arrived: 'הגיע', assembly: 'השתתף באסיפת ההיכרות', officeAccepted: 'סומן במשרד הגשמי (רישום בלבד, בלי פנייה למשרד)', unionReported: 'דווח לאיגוד', approved: 'מאושר לשיבוץ (ידני)', hold: 'עצירה ידנית' };
const FIELD_LABELS = { firstName: 'שם פרטי', lastName: 'שם משפחה', nickname: 'כינוי', birthDate: 'תאריך לידה', phone: 'טלפון', email: 'מייל', fatherName: 'שם האב', motherName: 'שם האם', fatherPhone: 'טלפון האב',
  motherPhone: 'טלפון האם', fatherEmail: 'מייל האב', motherEmail: 'מייל האם', city: 'עיר', country: 'מדינה', yeshiva: 'ישיבה', yeshivaId: 'ישיבה (מהרשימה)', track: 'מסלול', assignedTo: 'אחראי', tags: 'תגיות', note: 'הערה',
  phones: 'טלפונים נוספים', emails: 'מיילים נוספים' };
const SENSITIVE_NOTE = 'תשובות לשאלות רגישות (ת״ז, דרכון, מידע רפואי, משפחה ורקע) נמסרות רק למי שמנהל את הקבלה (כמו במסך), וכל עוד האדמין לא כיבה את "מידע רגיש לעוזר ולחיבורים" בהגדרות ה־AI; לאחרים הן מוסתרות. אלה פרטים רגישים שהתלמידים הסכימו למסור: השתמש בהם רק לצורך הבקשה, אל תעתיק אותם להודעות, לסיכומים או למקום אחר, ואל תחזור עליהם בלי צורך.';
const SCAN_HOWTO = 'איך מזהים: (1) לכל סריקה קוראים admission_scan_image (עד 6 בקריאה) וקוראים את השם שנכתב ביד בראש טופס ההיכרות (שם פרטי ושם משפחה; אם כתוב גם שם האב, עיר או ישיבה, גם אותם). '
  + '(2) מחפשים את השם ברשימה attendedWithoutForm, בסבלנות לכתיב אחר, לכינוי, לסדר הפוך ולתעתיק עברית־אנגלית. (3) רק כשמועמד אחד מתאים בבירור, מציעים שיוך ב־admission_assign_scan (אפשר כמה שיוכים יחד ב־assignments). '
  + '(4) טופס שהשם בו לא קריא, או שמתאים ליותר ממועמד אחד, או לאף אחד: לא משייכים. מסיימים ברשימה למנהל: מזהה הסריקה, שם הקובץ, מה נקרא בטופס, והמועמדים האפשריים. '
  + 'אם השם מתאים רק למישהו מ־acceptedNotMarkedAttended, אפשר להציע את השיוך, ולציין שצריך גם לסמן שהשתתף באסיפה.';

/** תשובות של טופס כשאלה ותשובה. תשובה רגישה יוצאת רק כש־open (המשתמש מנהל את הקבלה ו־aiSensitive לא כובה) והנתיב עצמו החזיר אותה. */
const briefAnswers = (list, open = false) => (list ?? []).filter(x => !x.empty).map(x => (x.hidden || (x.sensitive && !open)
  ? { id: x.id, q: x.label, a: 'מוסתר (שאלה רגישה)' } : { id: x.id, q: x.label, a: cut(x.text, 1500), ...(x.sensitive ? { sensitive: true } : {}) }));
/**
 * האם מותר להחזיר תשובות רגישות למשתמש הזה: רק למי שמנהל את הקבלה (אותה הרשאה שרואה אותן במסך), וכל עוד האדמין לא כיבה את aiSensitive
 * (ברירת המחדל: פעיל. החלטת המשתמש 20.11.2026: יש הסכמה של כל התלמידים להעביר את הפרטים לשירות חיצוני). בלי גישה למסד: מוסתר.
 */
async function sensitiveOk(h) {
  if (!h.db || !admCan(h.me, 'manage')) return false;
  try { return (await getSetting(h.db, 'ai', {}))?.aiSensitive !== false; } catch { return false; }
}

// ===== צורות קצרות =====
const briefRow = a => ({ id: a.id, no: a.no, name: a.name ?? applicantName(a), yeshiva: a.yeshiva ?? undefined, city: a.city ?? undefined, stage: a.stage ? stageLabel(a.stage) : undefined, stageKey: a.stage, grade: a.grade ?? undefined, gradeHint: a.gradeHint ?? undefined,
  decision: a.decision ? decisionLabel(a.decision) : undefined, track: a.track ? trackLabel(a.track) : undefined, missing: (a.missing ?? []).map(missingLabel), waitingSince: a.waitingSince ?? undefined,
  openConditions: a.openConditions || undefined, openRequests: a.openRequests || undefined, markedAtOffice: a.officeAcceptedAt ? true : undefined, reportedToUnion: a.unionReportedAt ? true : undefined,
  arrived: a.arrivedAt ? true : undefined, attendedAssembly: a.assemblyAt ? true : undefined, approvedForPlacement: a.approvedAt ? true : undefined, studentId: a.studentId ?? undefined });
const briefApplicant = a => ({ id: a.id, no: a.no, season: a.season, name: applicantName(a), nickname: a.nickname ?? undefined, birthDate: a.birthDate ?? undefined, phone: a.phone ?? undefined, email: a.email ?? undefined,
  father: a.fatherName ? { name: a.fatherName, phone: a.fatherPhone ?? undefined, email: a.fatherEmail ?? undefined } : undefined, mother: a.motherName ? { name: a.motherName, phone: a.motherPhone ?? undefined, email: a.motherEmail ?? undefined } : undefined,
  city: a.city ?? undefined, country: a.country ?? undefined, yeshiva: a.yeshiva ?? undefined, stage: a.stage ? stageLabel(a.stage) : undefined, stageKey: a.stage, stageSetByHand: a.stageManual || undefined,
  grade: a.grade ?? undefined, gradeNote: a.gradeNote ?? undefined, gradeHint: a.gradeHint ?? undefined, decision: a.decision ? decisionLabel(a.decision) : undefined, decisionKey: a.decision ?? undefined, decisionNote: a.decisionNote ?? undefined, decidedAt: day(a.decidedAt),
  track: a.track ? trackLabel(a.track) : undefined, trackKey: a.track ?? undefined, missing: (a.missing ?? []).map(missingLabel),
  conditions: (a.conditions ?? []).map(briefCondition),
  requests: (a.requests ?? []).map(r => ({ id: r.id, text: r.text, items: r.items?.length ? r.items : undefined, askedAt: day(r.at), done: !!r.doneAt })),
  markedAtOfficeAt: day(a.officeAcceptedAt), reportedToUnionAt: day(a.unionReportedAt), arrivedAt: day(a.arrivedAt), assemblyAt: day(a.assemblyAt), approvedForPlacementAt: day(a.approvedAt),
  heldByHand: a.hold ? (a.holdNote || true) : undefined, studentId: a.studentId ?? undefined, assignedTo: a.assignedTo ?? undefined, waitingSince: a.waitingSince ?? undefined, tags: a.tags?.length ? a.tags : undefined, note: a.note ?? undefined,
  hasIntroForm: a.introFile ? true : undefined, mergedInto: a.mergedInto ?? undefined });
const briefRecord = r => ({ recordId: r.id, officeId: r.officeId, name: r.name, nameEnglish: r.nameEn || undefined, birthDate: r.birthDate ?? undefined, phone: r.phone ?? undefined, email: r.email ?? undefined,
  father: r.fatherName || r.fatherPhone || r.fatherEmail ? { name: r.fatherName || undefined, phone: r.fatherPhone ?? undefined, email: r.fatherEmail ?? undefined } : undefined,
  mother: r.motherName || r.motherPhone || r.motherEmail ? { name: r.motherName || undefined, phone: r.motherPhone ?? undefined, email: r.motherEmail ?? undefined } : undefined,
  city: r.city || undefined, country: r.country || undefined, yeshiva: r.yeshiva || undefined, state: r.state, stateLabel: r.stateLabel, stateDate: r.stateDate ?? undefined, hasPhoto: r.hasPhoto, lastReadAt: r.fetchedAt ?? undefined,
  differences: (r.fields ?? []).filter(f => f.state === 'differs').map(f => ({ field: f.label, ours: f.ours, atOffice: f.theirs })) });
const briefRecordRow = r => ({ recordId: r.id, officeId: r.officeId, name: r.name, nameEnglish: r.nameEn || undefined, stateAtOffice: r.stateLabel, applicant: r.applicant ? { id: r.applicant.id, name: r.applicant.name, stage: stageLabel(r.applicant.stage), decision: r.applicant.decision ? decisionLabel(r.applicant.decision) : undefined } : null });
const briefUnion = r => ({ id: r.id, no: r.no, name: r.name, yeshiva: r.yeshiva || undefined, phone: r.phone ?? undefined, decision: decisionLabel(r.decision), decidedAt: day(r.decidedAt), approvedForPlacement: r.approved, reportedAt: day(r.reportedAt),
  status: { new: 'עוד לא דווח', 'approved-since': 'אושר לשיבוץ מאז הדיווח', 'unapproved-since': 'האישור לשיבוץ בוטל מאז הדיווח', reported: 'דווח', removed: 'ירד מהרשימה' }[r.status] ?? r.status });
const briefPreview = r => ({ applicant: r.applicant?.name, id: r.applicant?.id, skipped: r.deliveries?.length ? undefined : r.skipped ?? 'אין לאן לשלוח', subject: r.subject || undefined, text: r.deliveries?.length ? cut(r.text, 1200) : undefined,
  to: (r.deliveries ?? []).map(d => ({ channel: d.channel, address: d.address, who: d.who ?? undefined })), notes: r.notes?.length ? r.notes : undefined, emptyFields: r.emptyFields?.length ? r.emptyFields : undefined });
const briefStatus = r => ({ adapter: r.adapter, adapterLabel: r.adapterLabel, behind: r.adapter === 'endpoint' ? r.behindLabel : undefined, health: { ok: 'תקין', new: 'עוד לא סונכרן', warn: 'הקריאה האחרונה נכשלה', down: 'החיבור לא עובד', signin: 'נדרשת כניסה מחדש לחשבון Google בשרת הגשר', off: 'לא מחובר' }[r.health] ?? r.health,
  lastSyncAt: r.lastSyncAt ?? undefined, lastError: r.lastError?.message ?? undefined,
  lastSync: r.report ? { at: r.report.at, total: r.report.total, new: r.report.new, changed: r.report.changed, unchanged: r.report.unchanged, sensitiveFieldsDropped: r.report.dropped, failures: r.report.failures?.length || undefined } : undefined,
  records: r.counts?.records, linkedToApplicant: r.counts?.linked, withoutApplicant: r.counts?.unlinked, acceptedAtOffice: r.counts?.acceptedThere, acceptedHereNotMarkedAtOffice: r.counts?.acceptedWaiting,
  acceptedAtOfficeNotDecidedHere: r.counts?.ahead, registeredAtOfficeWithoutQuestionnaire: r.counts?.noQuestionnaire, acceptedHereNotRegisteredAtOffice: r.counts?.notRegistered });
const briefTemplate = (t, max = 4000) => ({ id: t.id, title: t.title, trigger: t.trigger || undefined, channels: t.channels, subject: t.subject || undefined, body: cut(t.body, max), auto: t.auto || undefined, active: t.active === false ? false : undefined });

// ===== תמונות וקבצים: ב־MCP כתוכן תמונה (או PDF מוטמע), בעוזר הפנימי כבלוקים שהמודל רואה =====
const IMAGE_MAX = 4_500_000;
const PDF_MAX = { mcp: 4_500_000, ai: 15_000_000 };
/**
 * items: [{ label, filename, mime, bytes, link }]. מחזיר ב־MCP { ...meta, mcpContent } וב־AI { blocks }.
 * תמונה גדולה מדי, או סוג שאינו תמונה / PDF: הסבר וקישור לצפייה במערכת.
 */
function media(h, head, items, meta = {}) {
  const parts = [];
  for (const it of items) {
    const mime = String(it.mime ?? '');
    const size = it.bytes?.length ?? 0;
    const image = mime.startsWith('image/');
    const pdf = mime === 'application/pdf';
    const tooBig = image ? size > IMAGE_MAX : pdf ? size > PDF_MAX[h.mode] : true;
    parts.push({ kind: 'text', text: `${it.label}${it.filename ? ` (${it.filename})` : ''}` });
    if (it.error) { parts.push({ kind: 'text', text: it.error }); continue; }
    if (tooBig) { parts.push({ kind: 'text', text: `${image || pdf ? 'הקובץ גדול מדי להעברה כאן' : 'אפשר לקרוא כאן רק תמונות ו־PDF'}. צפייה במערכת: ${it.link}` }); continue; }
    parts.push({ kind: image ? 'image' : 'pdf', mime, data: it.bytes.toString('base64'), link: it.link, filename: it.filename });
  }
  if (h.mode === 'mcp') {
    const content = [{ type: 'text', text: head }];
    for (const p of parts) {
      if (p.kind === 'text') content.push({ type: 'text', text: p.text });
      else if (p.kind === 'image') content.push({ type: 'image', data: p.data, mimeType: p.mime });
      else content.push({ type: 'resource', resource: { uri: p.link, mimeType: p.mime, blob: p.data } }, { type: 'text', text: `זה קובץ PDF. אם אינך יכול לקרוא אותו כאן, אפשר לצפות בו במערכת: ${p.link}` });
    }
    return { ...meta, mcpContent: content };
  }
  const blocks = [{ type: 'text', text: head }];
  for (const p of parts) {
    if (p.kind === 'text') blocks.push({ type: 'text', text: p.text });
    else if (p.kind === 'image') blocks.push({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } });
    else blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data }, title: p.filename || 'PDF' });
  }
  return { blocks };
}

// ===== עזרים שכל הכלים משתמשים בהם. h = { me, call(key, { query, body, raw }), origin, mode: 'mcp' | 'ai', db } =====
/** שמות המועמדים לכרטיס האישור: "לוי יוסף, כהן דוד ועוד 3" */
async function namesOf(h, ids) {
  const list = [...new Set((ids ?? []).map(String).filter(Boolean))];
  if (!list.length) return undefined;
  try {
    const r = await h.call('GET /api/admissions/message/people', { query: { ids: list.slice(0, 6).join(',') } });
    const byId = new Map((r.rows ?? []).map(x => [x.id, x.name ?? applicantName(x)]));
    const shown = list.slice(0, 6).map(id => byId.get(id) ?? id).join(', ');
    return list.length > 6 ? `${shown} ועוד ${list.length - 6}` : shown;
  } catch {
    if (list.length === 1) { try { return applicantName((await h.call('GET /api/admissions/applicant', { query: { id: list[0] } })).applicant); } catch { /* כמו שהוא */ } }
    return list.length === 1 ? list[0] : `${list.length} מועמדים`;
  }
}
/** השם של כל מועמד, לפי הסדר (לכרטיס שחייב לנקוב בכל תלמיד בשמו). מזהה שלא נמצא מוצג כמו שהוא. */
async function allNames(h, ids) {
  const list = [...new Set((ids ?? []).map(String).filter(Boolean))];
  let byId = new Map();
  try { byId = new Map(((await h.call('GET /api/admissions/message/people', { query: { ids: list.join(',') } })).rows ?? []).map(x => [x.id, `${x.name ?? applicantName(x)}${x.no ? ` (${x.no})` : ''}`])); } catch { /* מזהים בלבד */ }
  return list.map(id => byId.get(id) ?? id);
}
async function staffName(h, id) {
  if (!id) return 'בלי אחראי';
  try { return (await h.call('GET /api/admissions/message/config')).staff?.find(u => u.id === id)?.name ?? id; } catch { return id; }
}
/** המועמדים שהפעולה נוגעת בהם (לפי שדות הקלט שהם מזהי מועמד) */
const applicantIdsIn = (e, a) => Object.entries(e.input.properties ?? {}).flatMap(([k, p]) => (p === ID || p === AID ? [a[k]] : p === IDS ? (Array.isArray(a[k]) ? a[k] : []) : [])).filter(Boolean);
const labelOf = d => String(d ?? '').split(/[:(·.,]/)[0].trim().slice(0, 40) || 'פרט';
const show = v => cut(Array.isArray(v) ? v.map(x => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : v === true ? 'כן' : v === false ? 'לא' : v === null ? 'ריק' : String(v), 300);
/** כרטיס ברירת מחדל: הכותרת, אל מי, וכל פרט שנשלח (חוץ ממזהי המועמדים, שמוצגים כשמות) */
async function defaultCard(e, a, h) {
  const fields = [];
  for (const [k, p] of Object.entries(e.input.properties ?? {})) {
    if (a[k] === undefined || a[k] === '' || p === ID || p === AID || p === IDS) continue;
    fields.push([labelOf(p.description), show(a[k])]);
  }
  return { title: e.title, icon: e.icon ?? 'check', to: await namesOf(h, applicantIdsIn(e, a)), fields: fields.slice(0, 12) };
}
/** תשובה של נתיב "לכל מועמד" ({ results, ok, failed }) בקיצור */
const perId = r => (Array.isArray(r?.results) ? { done: r.ok ?? r.results.filter(x => x.ok !== false).length, failed: r.results.filter(x => x.ok === false).map(x => ({ id: x.id, error: x.error })), ...(r.ok == null ? {} : {}) } : r);

// =====================================================================================================================
// ACTIONS: כל פעולה במסכי הקבלה. read: run(a, h). write: body(a, h) או build(a, h) → { route, body } או { steps: [{ route, body }] }, ו־card(a, h).
// name: שם הכלי ב־MCP (ברירת מחדל admission_<key>). about: שורה אחת לקטלוג של העוזר. ai: false = יש לזה כלי ייעודי בעוזר.
// alwaysConfirm: בעוזר הפנימי דורש כרטיס אישור גם כשהאדמין כיבה את בקשת האישור.
// =====================================================================================================================
const R = (key, o) => ({ key, kind: 'read', ...o });
const W = (key, o) => ({ key, kind: 'write', ...o });
const q = (route, map = a => a) => ({ route, run: (a, h) => h.call(route, { query: map(a) }) });

const ACTIONS = [
  // ----------------------------------------------------------------- מעקב המועמדים ותיק המועמד
  R('export', { name: 'admissions_export', title: 'ייצוא רשימת מועמדים', perm: P.manage, about: 'שורות לייצוא: למשרד הגשמי, לאיגוד או הכל, עם אותם סינונים של הרשימה',
    description: 'השורות של "ייצוא" ממסך המועמדים: kind = office (למשרד הגשמי: מי שהתקבל במסלול המשרד) · union (לאיגוד) · all (כל העמודות). אותם סינונים כמו ברשימה. מחזיר את שמות העמודות ושורה לכל מועמד (עד limit, ברירת מחדל 300).',
    input: obj({ kind: en('סוג הייצוא', ['office', 'union', 'all']), season: SEASON, stage: en('שלב', STAGE_KEYS), queue: s('תור חריגים'), grade: s('דרגה'), track: s('מסלול'), decision: s('החלטה'), search: s('חיפוש חופשי'), limit: int('כמה שורות (עד 500)', 1, 500) }),
    routes: ['GET /api/admissions/export'],
    run: async (a, h) => {
      const r = await h.call('GET /api/admissions/export', { query: { kind: a.kind ?? 'all', season: a.season, stage: a.stage, queue: a.queue, grade: a.grade, track: a.track, decision: a.decision, q: a.search } });
      const headers = (r.columns ?? []).map(c => c.header);
      const rows = (r.rows ?? []).slice(0, Math.min(500, a.limit ?? 300)).map(x => ({ id: x.id, ...Object.fromEntries(headers.map((head, i) => [head, x.cells[i]])) }));
      return { kind: r.kind, season: r.season, filename: r.filename, total: (r.rows ?? []).length, columns: headers, rows };
    } }),
  W('save', { title: 'פרטי מועמד', perm: P.manage, idempotent: true, icon: 'edit', about: 'פתיחת תיק ידנית (בלי id) או עריכת פרטים (שם, טלפונים, מיילים, הורים, עיר, ישיבה, מסלול, אחראי, תגיות, הערה)',
    description: `פתיחת תיק מועמד ידנית (בלי id) או עריכת פרטים בתיק קיים, כמו בכרטיס המועמד. fields: רק מה שמשתנה, מתוך: ${Object.keys(FIELD_LABELS).join(', ')}. birthDate: YYYY-MM-DD. טלפון מחוץ לארה״ב ולישראל: עם קידומת המדינה. כל שינוי נרשם בהיסטוריה: מה היה ומה נהיה.`,
    input: obj({ id: ID, fields: free(`השדות: ${Object.entries(FIELD_LABELS).map(([k, v]) => `${k} (${v})`).join(', ')}`), season: s('מחזור לתיק חדש (ברירת מחדל: הנוכחי)') }, ['fields']),
    routes: ['POST /api/admissions/applicant/save'],
    body: a => ({ ...(a.id ? { id: String(a.id) } : {}), fields: a.fields, ...(a.season ? { season: a.season } : {}) }),
    card: async (a, h) => ({ title: a.id ? 'עדכון פרטי מועמד' : 'פתיחת תיק מועמד חדש', icon: 'edit', to: a.id ? await namesOf(h, [a.id]) : [a.fields?.lastName, a.fields?.firstName].filter(Boolean).join(' ') || undefined,
      fields: Object.entries(a.fields ?? {}).slice(0, 14).map(([k, v]) => [FIELD_LABELS[k] ?? k, show(v)]) }), done: 'הפרטים נשמרו' }),
  W('delete', { title: 'מחיקת תיק מועמד', perm: P.manage, destructive: true, alwaysConfirm: true, icon: 'trash', about: 'מחיקת תיק ריק (בלי טפסים, תכתובת או רשומה מהמשרד); תיק אחר מסמנים "ביטל"',
    description: 'מחיקה של תיק מועמד. רק תיק ריק: בלי טפסים, בלי תכתובת, בלי רשומה מהמשרד הגשמי, ושלא נפתח ממנו תלמיד. כל תיק אחר מסמנים "ביטל" (admission_decision_set עם withdrawn). אי אפשר לשחזר.',
    input: obj({ id: ID }, ['id']), routes: ['POST /api/admissions/delete'], body: a => ({ id: String(a.id) }),
    card: async (a, h) => ({ title: 'מחיקת תיק מועמד', icon: 'trash', to: await namesOf(h, [a.id]), fields: [['שים לב', 'רק תיק ריק נמחק. אי אפשר לשחזר אותו.']], confirm: 'מוחק' }), done: 'התיק נמחק' }),
  W('decision_set', { title: 'החלטה על מועמדים', perm: P.manage, about: 'החלטה למועמד אחד או לרבים (התקבל, בתנאי, בהמתנה, לא התקבל, ביטל, או ביטול ההחלטה)',
    description: `החלטה על מועמד אחד או רבים: decision (${DECISION_HELP}, או null לביטול ההחלטה), note. עם conditional אפשר להוסיף condition (תנאי קבלה). מועמד שההחלטה שלו לא משתנה נשאר כמו שהוא. אין שליחת הודעה: הודעה שולחים בנפרד.`,
    input: obj({ ids: IDS, decision: nul('ההחלטה', DECISION_KEYS), note: s('הערה להחלטה'), condition: NEW_CONDITION }, ['ids']), routes: ['POST /api/admissions/decision'],
    body: a => {
      if (a.decision === undefined) throw fail(400, `חסרה ההחלטה (decision): ${DECISION_HELP}, או null לביטול`);
      if (a.decision !== null && !DECISION_KEYS.includes(a.decision)) throw fail(400, `החלטה לא מוכרת. ${DECISION_HELP}`);
      return { ids: a.ids.map(String), decision: a.decision, note: a.note ? String(a.note) : '', ...(a.condition ? { condition: a.condition } : {}) };
    },
    card: async (a, h) => ({ title: a.ids?.length > 1 ? `החלטה על ${a.ids.length} מועמדים` : 'החלטה על מועמד', icon: 'check', to: await namesOf(h, a.ids),
      fields: [['החלטה', a.decision ? decisionLabel(a.decision) : 'ביטול ההחלטה'], ...(a.note ? [['הערה', String(a.note)]] : []), ...(a.condition ? conditionFields(a.condition) : [])] }), done: 'ההחלטה נשמרה', out: perId }),
  W('stage_set', { title: 'שלב ידני', perm: P.manage, idempotent: true, about: 'קביעת שלב ידנית, או חזרה לחישוב האוטומטי (stage: null)',
    description: `קביעת שלב ידנית למועמדים (stage: ${STAGE_HELP}), או null כדי לחזור לשלב שמחושב לבד.`, input: obj({ ids: IDS, stage: nul('השלב, או null לחישוב אוטומטי', STAGE_KEYS) }, ['ids']),
    routes: ['POST /api/admissions/stage'], body: a => ({ ids: a.ids.map(String), stage: a.stage ?? null }), out: perId,
    card: async (a, h) => ({ title: 'שלב ידני', icon: 'edit', to: await namesOf(h, a.ids), fields: [['שלב', a.stage ? stageLabel(a.stage) : 'חזרה לחישוב האוטומטי']] }) }),
  W('condition_save', { title: 'תנאי קבלה', perm: P.manage, about: 'הוספת תנאי קבלה (בלי condition.id; גם לכמה מועמדים) או עדכון תנאי קיים (מולא, ויתרנו, נפתח מחדש, נוסח)',
    description: 'תנאי קבלה: בלי condition.id מוסיפים תנאי חדש (אפשר לכמה מועמדים; מי שהתקבל הופך ל"התקבל בתנאי"). עם condition.id מעדכנים תנאי קיים של מועמד אחד: status (open / done / waived), text, blocks, note. מזהי התנאים: admission_get.',
    input: obj({ ids: IDS, condition: CONDITION }, ['ids', 'condition']), routes: ['POST /api/admissions/condition'], out: perId,
    body: a => ({ ids: a.ids.map(String), condition: a.condition }),
    card: async (a, h) => ({ title: a.condition?.id ? 'עדכון תנאי קבלה' : 'הוספת תנאי קבלה', icon: 'check', to: await namesOf(h, a.ids), fields: conditionFields(a.condition),
      ...(a.condition?.terms ? { text: String(a.condition.terms) } : {}) }) }),
  W('condition_remove', { title: 'הסרת תנאי קבלה', perm: P.manage, destructive: true, icon: 'trash', about: 'הסרה של תנאי קבלה מתיק (לא "ויתרנו": מחיקה)',
    description: 'הסרה של תנאי קבלה מתיק של מועמד (conditionId מ־admission_get). כדי לסמן שוויתרנו על תנאי עדיף admission_condition_save עם status: waived.',
    input: obj({ id: ID, conditionId: s('מזהה התנאי') }, ['id', 'conditionId']), routes: ['POST /api/admissions/condition/remove'], body: a => ({ id: String(a.id), conditionId: String(a.conditionId) }), out: perId }),
  W('request_add', { title: 'בקשת השלמה מהמועמד', perm: P.manage, icon: 'edit', about: 'בקשת השלמה שהמועמד רואה באזור האישי שלו באתר (text ו/או items = מזהי שאלות)',
    description: 'בקשת השלמה: המועמד רואה אותה באזור האישי שלו באתר. text = מה מבקשים, items = מזהי השאלות בטופס שצריך להשלים (מ־admission_get). אפשר לכמה מועמדים.',
    input: obj({ ids: IDS, text: s('מה מבקשים'), items: arr('מזהי השאלות להשלמה') }, ['ids']), routes: ['POST /api/admissions/request'], out: perId,
    body: a => { const text = String(a.text ?? '').trim(); const items = Array.isArray(a.items) ? a.items.map(String) : []; if (!text && !items.length) throw fail(400, 'בבקשת השלמה צריך לכתוב מה מבקשים, או לבחור שאלות'); return { ids: a.ids.map(String), text, items }; },
    card: async (a, h) => ({ title: 'בקשת השלמה מהמועמד', icon: 'edit', to: await namesOf(h, a.ids), fields: a.items?.length ? [['שאלות להשלמה', String(a.items.length)]] : [], ...(a.text ? { text: String(a.text), editable: true } : {}) }), done: 'הבקשה נשמרה' }),
  W('request_done', { title: 'בקשת השלמה טופלה', perm: P.manage, idempotent: true, about: 'סימון בקשת השלמה כטופלה (done: false פותח אותה שוב)',
    description: 'סימון בקשת השלמה כטופלה (requestId מ־admission_get), או פתיחה מחדש שלה עם done: false.',
    input: obj({ id: ID, requestId: s('מזהה הבקשה'), done: bool('טופלה (ברירת מחדל true)') }, ['id', 'requestId']), routes: ['POST /api/admissions/request/done'],
    body: a => ({ id: String(a.id), requestId: String(a.requestId), done: a.done !== false }), out: perId }),
  W('milestone_set', { title: 'אבן דרך בתיק', perm: P.manage, idempotent: true, about: 'הגיע, השתתף באסיפה, סומן במשרד (רישום בלבד), דווח לאיגוד, אישור ידני לשיבוץ, עצירה ידנית; value: false מבטל',
    description: `סימון או ביטול של אבן דרך למועמדים: what = ${Object.entries(MILESTONES).map(([k, v]) => `${k} (${v})`).join(' · ')}. value: false מבטל. note: הערה (ב־hold: הסיבה). phone: הטלפון שמסר באסיפה. officeAccepted כאן רק רושם שזה כבר נעשה במשרד; את הסימון במשרד עצמו עושה admission_office_accept.`,
    input: obj({ ids: IDS, what: en('אבן הדרך', Object.keys(MILESTONES)), value: bool('לסמן (true, ברירת מחדל) או לבטל (false)'), note: s('הערה'), phone: s('טלפון שנמסר באסיפה') }, ['ids', 'what']),
    routes: ['POST /api/admissions/milestone'], out: perId,
    body: a => ({ ids: a.ids.map(String), what: a.what, value: a.value !== false, ...(a.note ? { note: String(a.note) } : {}), ...(a.phone ? { phone: String(a.phone) } : {}) }),
    card: async (a, h) => ({ title: a.value === false ? `ביטול: ${MILESTONES[a.what] ?? a.what}` : MILESTONES[a.what] ?? a.what, icon: 'check', to: await namesOf(h, a.ids), fields: [...(a.note ? [['הערה', String(a.note)]] : []), ...(a.phone ? [['טלפון', String(a.phone)]] : [])] }) }),
  W('assign', { title: 'אחראי על התיק', perm: P.manage, idempotent: true, icon: 'users', about: 'קביעת אחראי לתיקים (userId מ־admissions_message_config_get), או null',
    description: 'קביעת איש הצוות האחראי על תיקי מועמדים (userId = מזהה משתמש מצוות הקבלה; null = בלי אחראי). הצוות ומזהיו: admissions_message_config_get (staff).',
    input: obj({ ids: IDS, userId: nul('מזהה האחראי, או null') }, ['ids']), routes: ['POST /api/admissions/assign'], body: a => ({ ids: a.ids.map(String), userId: a.userId || null }), out: perId,
    card: async (a, h) => ({ title: 'אחראי על התיק', icon: 'users', to: await namesOf(h, a.ids), fields: [['אחראי', await staffName(h, a.userId)]] }) }),
  W('tags_update', { title: 'תגיות', perm: P.manage, idempotent: true, about: 'הוספה והסרה של תגיות (add, remove)',
    description: 'הוספה (add) והסרה (remove) של תגיות לתיקי מועמדים. עד 20 תגיות לתיק.', input: obj({ ids: IDS, add: arr('תגיות להוספה'), remove: arr('תגיות להסרה') }, ['ids']),
    routes: ['POST /api/admissions/tags'], body: a => ({ ids: a.ids.map(String), add: (a.add ?? []).map(String), remove: (a.remove ?? []).map(String) }), out: perId }),
  W('track_set', { title: 'מסלול הלינה והתשלום', perm: P.manage, idempotent: true, about: 'מסלול: המשרד הגשמי, האיגוד, שניהם, בלי לינה (או null)',
    description: `מסלול הלינה והתשלום למועמדים: track (${TRACK_HELP}, או null = לא ידוע).`, input: obj({ ids: IDS, track: nul('המסלול', TRACK_KEYS) }, ['ids']),
    routes: ['POST /api/admissions/track'], body: a => ({ ids: a.ids.map(String), track: a.track ?? null }), out: perId,
    card: async (a, h) => ({ title: 'מסלול הלינה והתשלום', icon: 'check', to: await namesOf(h, a.ids), fields: [['מסלול', a.track ? trackLabel(a.track) : 'לא ידוע']] }) }),
  W('note_add', { title: 'הערה בתיק המועמד', perm: P.manage, icon: 'edit', about: 'הערה בהיסטוריה של התיק (לא נשלחת למועמד)',
    description: 'הערה בהיסטוריה של תיקי מועמדים. לא נשלחת למועמד.', input: obj({ ids: IDS, text: s('ההערה') }, ['ids', 'text']), routes: ['POST /api/admissions/note'], out: perId,
    body: a => { const text = String(a.text ?? '').trim(); if (!text) throw fail(400, 'ההערה ריקה'); return { ids: a.ids.map(String), text }; },
    card: async (a, h) => ({ title: 'הערה בתיק המועמד', icon: 'edit', to: await namesOf(h, a.ids), fields: [], text: String(a.text ?? ''), editable: true }), done: 'ההערה נשמרה' }),
  R('rules_get', { name: 'admissions_rules_get', title: 'החלטה מוצעת לפי דרגה', perm: P.view, about: 'הכללים: איזו החלטה מוצעת לכל דרגה (והתנאי שמצטרף)',
    description: `הכללים של "החלטה מוצעת לפי הדרגה": לכל דרגה (${GRADES.join(' ')}), איזו החלטה מוצעת (התקבל / בתנאי עם תנאי / בלי הצעה).`, input: obj({}), ...q('GET /api/admissions/rules') }),
  W('rules_save', { name: 'admissions_rules_save', title: 'שינוי הכללים של החלטה לפי דרגה', perm: P.manage, destructive: true, alwaysConfirm: true, idempotent: true, icon: 'settings', about: 'שינוי הכללים: { "א+": { decision: accepted }, "ב-": { decision: conditional, condition: { kind, text } } }',
    description: 'שינוי הכללים של "החלטה מוצעת לפי הדרגה". rules: { דרגה: { decision: accepted | conditional | none, condition: { kind, text, blocks } } }. דרגה שלא נשלחה מקבלת את ברירת המחדל. זו הגדרה: קרא קודם admissions_rules_get.',
    input: obj({ rules: free('הכללים לפי דרגה') }, ['rules']), routes: ['POST /api/admissions/rules'], body: a => ({ rules: a.rules }),
    card: async a => ({ title: 'שינוי הכללים של החלטה לפי דרגה', icon: 'settings', fields: Object.entries(a.rules ?? {}).slice(0, 9).map(([g, r]) => [g, `${r?.decision === 'none' ? 'בלי הצעה' : decisionLabel(r?.decision) || r?.decision}${r?.condition?.text ? `: ${r.condition.text}` : ''}`]) }) }),
  R('rules_preview', { name: 'admissions_rules_preview', title: 'מה הכללים מציעים', perm: P.manage, about: 'לכל מועמד שנבחר: מה הכללים מציעים לפי הדרגה שלו, ומי ידולג (בלי לשנות דבר)',
    description: 'לפני "החל לפי הדרגה": לכל מועמד שנבחר, ההחלטה שהכללים מציעים לפי הדרגה שלו, ומי ידולג ולמה (עוד לא דורג, כבר יש החלטה). לא משנה דבר.',
    input: obj({ ids: IDS }, ['ids']), routes: ['POST /api/admissions/rules/preview'], run: (a, h) => h.call('POST /api/admissions/rules/preview', { body: { ids: a.ids.map(String) } }) }),
  W('rules_apply', { name: 'admissions_rules_apply', title: 'החלטה לפי הדרגה', perm: P.manage, about: 'החלת ההחלטה המוצעת לפי הדרגה על המועמדים שנבחרו (overwrite: גם למי שכבר יש החלטה)',
    description: 'מחיל את ההחלטה שהכללים מציעים לפי הדרגה (ואת התנאי שמצטרף) על המועמדים שנבחרו. מי שכבר יש לו החלטה נשאר כמו שהוא, אלא אם overwrite: true. כדאי לבדוק קודם עם admissions_rules_preview.',
    input: obj({ ids: IDS, overwrite: bool('לדרוס החלטה קיימת') }, ['ids']), routes: ['POST /api/admissions/rules/apply'], body: a => ({ ids: a.ids.map(String), overwrite: a.overwrite === true }), out: perId, done: 'ההחלטות נשמרו' }),

  // ----------------------------------------------------------------- דירוג
  R('grade_queue', { name: 'admissions_grade_queue', title: 'תור הדירוג', perm: P.grade, about: 'מי ממתין לדרגה: זיהוי, ההצעה המחושבת עם ההסבר, ההערכות מההמלצה',
    description: 'התור של המדרג: filter = ungraded (יש שאלון והמלצה ואין דרגה, ברירת מחדל) · partial (אין דרגה וחסר טופס) · graded · all; yeshiva לסינון. לכל מועמד: זיהוי, ההצעה המחושבת עם ההסבר, וההערכות מההמלצה. מחזיר גם כמה דורגו.',
    input: obj({ season: SEASON, filter: en('סינון', ['ungraded', 'partial', 'graded', 'all']), yeshiva: s('ישיבה'), limit: int('כמה (עד 300)', 1, 300) }), routes: ['GET /api/admissions/grade/queue'],
    run: async (a, h) => { const r = await h.call('GET /api/admissions/grade/queue', { query: { season: a.season, filter: a.filter, yeshiva: a.yeshiva } }); return { ...r, rows: cap(r.rows, a.limit ?? 120) }; } }),
  R('grade_forms', { title: 'השאלון וההמלצה לדירוג', perm: P.grade, about: 'השאלון וההמלצה של מועמד, כפי שהמדרג רואה (בלי פרטי קשר ובלי תשובות רגישות)',
    description: 'השאלון וההמלצה של מועמד אחד, כפי שהמדרג צריך אותם: התשובות, מי המליץ, וטבלת ההערכות. בלי פרטי קשר ובלי תשובות רגישות.', input: obj({ id: ID }, ['id']), ...q('GET /api/admissions/grade/forms', a => ({ id: a.id })) }),
  W('grade_set', { title: 'דרגה למועמד', perm: P.grade, idempotent: true, about: `קביעת דרגה (${GRADES.join(' ')}) או null למחיקה, עם הערה`,
    description: `קביעת דרגה למועמד: grade (${GRADES.join(' ')}, או null למחיקה), note = הערת המדרג (אפשר לשלוח רק אותה).`, input: obj({ id: ID, grade: nul('הדרגה', GRADES), note: s('הערת המדרג') }, ['id']),
    routes: ['POST /api/admissions/grade'],
    body: a => { if (a.grade === undefined && a.note === undefined) throw fail(400, 'לא נשלחה דרגה'); if (a.grade != null && !GRADES.includes(a.grade)) throw fail(400, `דרגה לא מוכרת. הדרגות: ${GRADES.join(' ')}`); return { id: String(a.id), ...pick(a, ['grade', 'note']) }; },
    card: async (a, h) => ({ title: a.grade === null ? 'מחיקת הדרגה' : 'דרגה למועמד', icon: 'check', to: await namesOf(h, [a.id]), fields: [...(a.grade !== undefined ? [['דרגה', a.grade ?? 'בלי דרגה']] : []), ...(a.note ? [['הערה', String(a.note)]] : [])] }), done: 'הדרגה נשמרה' }),
  R('grade_settings_get', { name: 'admissions_grade_settings_get', title: 'הגדרות ההצעה לדרגה', perm: P.manage, about: 'איך מחושבת הצעת הדרגה: משקלים, נקודות, דגלים',
    description: 'ההגדרות של הצעת הדרגה המחושבת: הנקודות לכל מקום בסולם, המשקל של כל שורה בטבלת ההערכות, הדגלים מהשאלון שמורידים את ההצעה, וברירות המחדל.', input: obj({}), ...q('GET /api/admissions/grade/settings') }),
  W('grade_settings_save', { name: 'admissions_grade_settings_save', title: 'שינוי ההגדרות של הצעת הדרגה', perm: P.manage, destructive: true, alwaysConfirm: true, idempotent: true, icon: 'settings', about: 'שינוי ההגדרות של הצעת הדרגה (hint), או reset לברירת המחדל',
    description: 'שינוי ההגדרות של הצעת הדרגה המחושבת: hint = רק מה שמשתנה (points, weights, flags, thresholds כפי ש־admissions_grade_settings_get מחזיר), או reset: true לחזרה לברירת המחדל. ההצעות מחושבות מחדש לכל המחזור.',
    input: obj({ hint: free('ההגדרות שמשתנות'), reset: bool('חזרה לברירת המחדל') }), routes: ['POST /api/admissions/grade/settings'], body: a => (a.reset === true ? { reset: true } : { hint: a.hint }) }),
  R('photo', { title: 'התמונה של מועמד', perm: P.any, media: true, about: 'התמונה שבתיק המועמד (מוחזרת כתמונה)',
    description: 'התמונה שבתיק של מועמד, כתמונה שאפשר לראות.', input: obj({ id: ID }, ['id']), routes: ['GET /api/admissions/flow/photo'],
    run: async (a, h) => {
      const f = await h.call('GET /api/admissions/flow/photo', { query: { id: a.id }, raw: true });
      return media(h, `התמונה של המועמד ${a.id}`, [{ label: 'התמונה', mime: f.type, bytes: f.raw, link: `${h.origin}/admissions/a/${encodeURIComponent(a.id)}` }], { id: a.id });
    } }),

  // ----------------------------------------------------------------- אסיפת ההיכרות וטופסי ההיכרות הסרוקים
  R('assembly_list', { name: 'admissions_assembly_list', title: 'אסיפת ההיכרות', perm: P.manage, about: 'המתקבלים: מי הגיע, מי השתתף באסיפה, מי נסרק, מי מאושר לשיבוץ, ומה מעכב',
    description: 'אסיפת ההיכרות: המתקבלים של המחזור, עם מי הגיע, מי השתתף, מי נסרק טופס ההיכרות שלו, מי מאושר לשיבוץ ומה מעכב; המונים; והסריקות שעוד לא שויכו. q = חיפוש שם או מספר; all: גם מי שעוד לא התקבל.',
    input: obj({ season: SEASON, q: s('חיפוש'), all: bool('גם מי שלא התקבל') }), routes: ['GET /api/admissions/assembly/list'],
    run: async (a, h) => { const r = await h.call('GET /api/admissions/assembly/list', { query: { season: a.season, q: a.q, all: a.all ? '1' : undefined } }); return { ...r, rows: cap(r.rows, 400) }; } }),
  W('assembly_checkin', { title: 'השתתפות באסיפת ההיכרות', perm: P.manage, about: 'סימון שהשתתף באסיפה (ושהגיע), עם הטלפון שמסר; undo: true מבטל',
    description: 'סימון השתתפות באסיפת ההיכרות (וגם "הגיע" אם עוד לא סומן), עם phone = הטלפון שהתלמיד מסר בדלת (רשות). undo: true מבטל את הסימון. האישור לשיבוץ מחושב מזה לבד.',
    input: obj({ id: ID, phone: s('הטלפון שמסר'), undo: bool('ביטול הסימון') }, ['id']), routes: ['POST /api/admissions/assembly/checkin'],
    body: a => ({ id: String(a.id), ...(a.phone ? { phone: String(a.phone) } : {}), ...(a.undo === true ? { undo: true } : {}) }),
    card: async (a, h) => ({ title: a.undo ? 'ביטול ההשתתפות באסיפה' : 'השתתף באסיפת ההיכרות', icon: 'check', to: await namesOf(h, [a.id]), fields: a.phone ? [['טלפון', String(a.phone)]] : [] }) }),
  W('scans_upload', { title: 'העלאת טופסי היכרות סרוקים', perm: P.manage, about: 'העלאת סריקות (dataUrl); בלי applicantId משויך לבד לפי שם הקובץ, אחרת נכנס למגש',
    description: 'העלאת טופסי היכרות סרוקים: files = [{ applicantId (רשות), filename, dataUrl: "data:image/jpeg;base64,…" או PDF }], עד 10 בקריאה (בחיבור: עד כמגה בייט בסך הכל). קובץ בלי מועמד משויך לבד לפי שם הקובץ (מספר הפנייה או השם), ומה שלא זוהה מחכה במגש הסריקות.',
    input: obj({ files: arr('הקבצים', obj({ applicantId: s('מזהה מועמד (רשות)'), filename: s('שם הקובץ'), dataUrl: s('data URL של התמונה או ה־PDF') }, ['dataUrl']), { minItems: 1, maxItems: 10 }), season: SEASON }, ['files']),
    routes: ['POST /api/admissions/assembly/scans'], body: a => ({ files: a.files, ...(a.season ? { season: a.season } : {}) }),
    card: async (a, h) => ({ title: `העלאת ${a.files?.length ?? 0} טופסי היכרות סרוקים`, icon: 'upload', to: await namesOf(h, (a.files ?? []).map(f => f.applicantId).filter(Boolean)), fields: [['קבצים', (a.files ?? []).map(f => f.filename || 'סריקה').join(', ')]] }) }),
  W('assign_scan', { title: 'שיוך טופס היכרות סרוק למועמד', perm: P.manage, ai: false, about: 'שיוך סריקה למועמד (או כמה שיוכים יחד)',
    description: `שיוך טופס היכרות סרוק (fileId מ־admission_unassigned_scans) למועמד (applicantId), או כמה שיוכים יחד ב־assignments (עד 40). applicantId: null מחזיר סריקה למגש. ${SCAN_HOWTO}`,
    input: obj({ fileId: s('מזהה הסריקה'), applicantId: nul('מזהה המועמד, או null להחזרה למגש'), assignments: arr('כמה שיוכים יחד', obj({ fileId: s('מזהה הסריקה'), applicantId: nul('מזהה המועמד') }, ['fileId']), { maxItems: 40 }) }),
    routes: ['POST /api/admissions/assembly/assign'], build: a => ({ steps: scanAssignments(a).map(x => ({ route: 'POST /api/admissions/assembly/assign', body: x })) }), card: (a, h) => scanCard(a, h), done: 'הסריקות שויכו' }),
  W('scan_remove', { title: 'מחיקת סריקה שהועלתה בטעות', perm: P.manage, destructive: true, icon: 'trash', about: 'מחיקת סריקה שעוד לא שויכה (הועלתה בטעות)',
    description: 'מחיקה של טופס היכרות סרוק שהועלה בטעות. רק סריקה שעוד לא שויכה למועמד (סריקה משויכת מחזירים קודם למגש).', input: obj({ fileId: s('מזהה הסריקה') }, ['fileId']),
    routes: ['POST /api/admissions/assembly/scan/remove'], body: a => ({ fileId: String(a.fileId) }) }),
  R('scan_image', { title: 'טופס היכרות סרוק', perm: P.view, media: true, ai: false, about: 'הסריקה עצמה, כתמונה שהמודל רואה',
    description: `טופס היכרות סרוק כתמונה שאפשר לקרוא (id, או ids עד 6). PDF מוחזר כקובץ מוטמע עם קישור לצפייה במערכת; קובץ גדול מדי: קישור בלבד. הצפייה נרשמת ביומן. ${SCAN_HOWTO}`,
    input: obj({ id: s('מזהה הסריקה (fileId)'), ids: arr('כמה סריקות (עד 6)', { type: 'string' }, { maxItems: 6 }) }), routes: ['GET /api/admissions/assembly/scan'], run: (a, h) => scanImages(a, h) }),
  R('unassigned_scans', { title: 'סריקות שלא שויכו', perm: P.manage, ai: false, about: 'מגש הסריקות שלא שויכו, ורשימת מי שהשתתף באסיפה ואין לו טופס',
    description: `טופסי היכרות סרוקים שעוד לא שויכו למועמד (מזהה, שם הקובץ, מתי הועלה), ורשימת מי שהשתתף באסיפת ההיכרות ואין לו טופס (שם, מספר פנייה, כינוי, ישיבה) לבחירה. ${SCAN_HOWTO}`,
    input: obj({ season: SEASON }), routes: ['GET /api/admissions/assembly/list'], run: (a, h) => unassignedScans(a, h) }),
  W('handover', { name: 'admissions_handover', title: 'פתיחה כתלמידים', perm: P.manage, about: 'פתיחת מועמדים שהתקבלו כתלמידים במסד (בדיקת כפילות; force / linkTo)',
    description: 'פתיחת מועמדים שהתקבלו כתלמידים במסד התלמידים (צריך גם הרשאה להוסיף תלמידים): groupId, kvutzaYear, status (trial / active), enrolledOn (YYYY-MM-DD). מועמד שנראה כמו תלמיד קיים חוזר עם duplicateOf ולא נפתח, אלא אם force: true, או linkTo = מזהה התלמיד הקיים (למועמד אחד).',
    input: obj({ ids: IDS, groupId: s('מזהה קבוצת רישום'), kvutzaYear: s('שנת קבוצה'), status: en('סטטוס', ['trial', 'active']), enrolledOn: s('תאריך כניסה YYYY-MM-DD'), force: bool('לפתוח גם כשנראה כפול'), linkTo: s('מזהה תלמיד קיים לקישור') }, ['ids']),
    routes: ['POST /api/admissions/handover'], body: a => ({ ids: a.ids.map(String), ...pick(a, ['groupId', 'kvutzaYear', 'status', 'enrolledOn', 'linkTo']), ...(a.force === true ? { force: true } : {}) }), done: 'ההעברה למסד התלמידים בוצעה' }),
  R('by_student', { title: 'תיק הקבלה של תלמיד', perm: P.view, about: 'תיק הקבלה שממנו נפתח תלמיד (studentId)',
    description: 'תיק הקבלה של תלמיד קיים (studentId): מאיזה תיק נפתח, השלב, ההחלטה, הדרגה, ומה היה בו בקצרה.', input: obj({ studentId: s('מזהה התלמיד') }, ['studentId']), ...q('GET /api/admissions/by-student', a => ({ id: a.studentId })) }),

  // ----------------------------------------------------------------- טפסים ובונה השאלות
  R('forms_list', { name: 'admissions_forms_list', title: 'הטפסים', perm: P.manage, about: 'כל הטפסים: קישור ציבורי, מצב (מפורסם, שינויים שלא פורסמו, פתוח / סגור), כמה מולאו',
    description: 'כל טפסי הקבלה: שם, סוג, הקישור באתר הציבורי, הגרסה, פתוח או סגור למילוי, האם יש שינויים שלא פורסמו, כמה טיוטות וכמה נשלחו.', input: obj({}), ...q('GET /api/admissions/forms') }),
  R('form_get', { title: 'טופס לעריכה', perm: P.manage, about: 'טופס אחד: השאלות (טיוטה ומפורסם), הגרסאות, ומה השתנה מאז הפרסום',
    description: 'טופס אחד לעריכה: ההגדרה המלאה (הטיוטה והגרסה המפורסמת: עמודים, שאלות, סוגים, אפשרויות, תנאי הצגה), ההגדרות, היסטוריית הגרסאות, מזהי שאלות שכבר היו (אסור לחזור עליהם), ומה השתנה מאז הפרסום. rev: לשמירה.',
    input: obj({ id: s('מזהה הטופס (מ־admissions_forms_list)') }, ['id']), ...q('GET /api/admissions/form', a => ({ id: a.id })) }),
  R('form_version_get', { title: 'גרסה קודמת של טופס', perm: P.manage, about: 'גרסה שפורסמה בעבר: ההגדרה ומה השתנה בה',
    description: 'גרסה שפורסמה בעבר של טופס: ההגדרה כפי שהייתה, ומה השתנה בה לעומת הגרסה שלפניה.', input: obj({ id: s('מזהה הטופס'), version: int('מספר הגרסה', 1) }, ['id', 'version']),
    ...q('GET /api/admissions/form/version', a => ({ id: a.id, version: a.version })) }),
  W('form_save', { title: 'שמירת טיוטה של טופס', perm: P.manage, idempotent: true, icon: 'edit', about: 'שמירת טיוטה (draft = ההגדרה המלאה); לא מתפרסם',
    description: 'שמירת הטיוטה של טופס: draft = ההגדרה המלאה של הטופס (כמו ב־admission_form_get: intro, done, items), title, settings (verify, channels, editAfter, closedText; channels: מה אפשר לאמת, sms = טלפון ו־email = מייל. whatsapp שמור בטפסים ישנים ופירושו גם טלפון: איך הקוד נשלח לטלפון קובע מתג אחד לכל המערכת, whatsapp_codes). rev מ־admission_form_get מונע דריסה של שינוי שנעשה בינתיים. השמירה לא מפרסמת: הטופס באתר לא משתנה עד admission_form_publish.',
    input: obj({ id: s('מזהה הטופס'), draft: free('ההגדרה המלאה'), title: s('שם הטופס'), settings: free('הגדרות הטופס'), rev: s('הגרסה שנקראה (rev)') }, ['id', 'draft']), routes: ['POST /api/admissions/form/save'],
    body: a => ({ id: String(a.id), draft: a.draft, ...pick(a, ['title', 'settings', 'rev']) }),
    card: async a => ({ title: 'שמירת טיוטה של טופס', icon: 'edit', to: a.title || a.id, fields: [['שאלות בטיוטה', String((a.draft?.items ?? []).filter(i => i?.type !== 'section').length)], ['פרסום', 'לא: הטיוטה בלבד']] }), done: 'הטיוטה נשמרה' }),
  W('form_publish', { title: 'פרסום טופס', perm: P.manage, destructive: true, alwaysConfirm: true, icon: 'send', about: 'פרסום הטיוטה באתר (גרסה חדשה)',
    description: 'פרסום הטיוטה של טופס: היא נהיית הגרסה שממלאים באתר הציבורי (גרסה חדשה). open: לפתוח או לסגור יחד עם הפרסום. כדאי לראות קודם מה השתנה ב־admission_form_get.',
    input: obj({ id: s('מזהה הטופס'), open: bool('פתוח למילוי אחרי הפרסום'), rev: s('הגרסה שנקראה (rev)') }, ['id']), routes: ['POST /api/admissions/form/publish'], body: a => ({ id: String(a.id), ...pick(a, ['open', 'rev']) }),
    card: async (a, h) => {
      let f = null; try { f = await h.call('GET /api/admissions/form', { query: { id: a.id } }); } catch { /* הכרטיס בלי פירוט */ }
      const lines = (f?.changes?.lines ?? []).slice(0, 8).map(l => (typeof l === 'string' ? l : l.text ?? JSON.stringify(l)));
      return { title: 'פרסום טופס', icon: 'send', to: f?.form?.title ?? a.id, fields: [['גרסה', String((f?.form?.version ?? 0) + 1)], ...(a.open != null ? [['פתוח למילוי', a.open ? 'כן' : 'לא']] : [])], ...(lines.length ? { text: lines.join('\n') } : {}), confirm: 'מפרסם' };
    }, done: 'הטופס פורסם' }),
  W('form_open_set', { title: 'פתיחה או סגירה של טופס', perm: P.manage, idempotent: true, about: 'פתיחה או סגירה של טופס למילוי (closedText: מה רואים כשסגור)',
    description: 'פתיחה (open: true) או סגירה (open: false) של טופס למילוי באתר, בלי לגעת בשאלות. closedText: מה רואים כשהטופס סגור.', input: obj({ id: s('מזהה הטופס'), open: bool('פתוח'), closedText: s('הודעה כשסגור') }, ['id', 'open']),
    routes: ['POST /api/admissions/form/open'], body: a => ({ id: String(a.id), open: a.open === true, ...pick(a, ['closedText']) }) }),
  W('form_discard', { title: 'ביטול השינויים בטיוטה', perm: P.manage, destructive: true, icon: 'trash', about: 'ביטול כל השינויים שלא פורסמו (הטיוטה חוזרת לגרסה המפורסמת)',
    description: 'ביטול כל השינויים שלא פורסמו בטופס: הטיוטה חוזרת להיות הגרסה המפורסמת. אי אפשר להחזיר את מה שבוטל.', input: obj({ id: s('מזהה הטופס') }, ['id']), routes: ['POST /api/admissions/form/discard'], body: a => ({ id: String(a.id) }) }),
  W('form_restore', { title: 'שחזור גרסה קודמת לטיוטה', perm: P.manage, about: 'גרסה ישנה חוזרת להיות הטיוטה (לא מתפרסמת לבד)',
    description: 'גרסה שפורסמה בעבר חוזרת להיות הטיוטה (לא מתפרסמת לבד). שאלות שנוספו מאז ויש עליהן תשובות נשארות, כבויות.', input: obj({ id: s('מזהה הטופס'), version: int('מספר הגרסה', 1) }, ['id', 'version']),
    routes: ['POST /api/admissions/form/restore'], body: a => ({ id: String(a.id), version: Number(a.version) }) }),
  W('form_create', { title: 'טופס חדש', perm: P.manage, icon: 'edit', about: 'טופס נוסף (title, slug באנגלית)',
    description: 'יצירת טופס נוסף (מלבד טופס המועמד וטופס ההמלצה): title, slug = הכתובת באתר (אותיות קטנות באנגלית, ספרות ומקף, מתחילה באות). הטופס נוצר סגור ובלי פרסום.',
    input: obj({ title: s('שם הטופס'), slug: s('הכתובת באתר, למשל mivchan') }, ['title', 'slug']), routes: ['POST /api/admissions/form/create'], body: a => ({ kind: 'other', title: String(a.title), slug: String(a.slug) }) }),
  W('form_delete', { title: 'מחיקת טופס', perm: P.manage, destructive: true, alwaysConfirm: true, icon: 'trash', about: 'מחיקת טופס שלא מילאו אותו (לא שני הטפסים המובנים)',
    description: 'מחיקת טופס. רק טופס שאף אחד לא מילא (גם לא טיוטה), ולא טופס המועמד או טופס ההמלצה. אי אפשר לשחזר.', input: obj({ id: s('מזהה הטופס') }, ['id']), routes: ['POST /api/admissions/form/delete'], body: a => ({ id: String(a.id) }),
    card: async a => ({ title: 'מחיקת טופס', icon: 'trash', to: a.id, fields: [['שים לב', 'אי אפשר לשחזר טופס שנמחק']], confirm: 'מוחק' }), done: 'הטופס נמחק' }),
  W('form_preview_link', { title: 'קישור לתצוגה מקדימה של טופס', perm: P.manage, aiDirect: true, about: 'קישור לשעתיים שמציג את הטיוטה באתר (בלי אפשרות לשלוח)',
    description: 'קישור לתצוגה מקדימה של הטיוטה באתר הציבורי, לשעתיים. הקישור מציג בלבד: אי אפשר לשלוח דרכו טופס.', input: obj({ id: s('מזהה הטופס') }, ['id']), routes: ['POST /api/admissions/form/preview'], body: a => ({ id: String(a.id) }) }),
  R('submission_get', { title: 'טופס שמולא', perm: P.any, about: 'טופס שמולא: שאלה ותשובה (רגישות מוסתרות), קבצים, פרטי קשר; edit: גם ההגדרה והערכים',
    description: `טופס שמולא (מזהה מ־admission_get): שאלה ותשובה לפי הגרסה שבה מולא, הקבצים שצורפו ופרטי הקשר שאומתו. edit: true (ניהול): גם ההגדרה והערכים, לתיקון ב־admission_submission_save. ${SENSITIVE_NOTE}`,
    input: obj({ id: s('מזהה הטופס שמולא'), edit: bool('גם ההגדרה והערכים') }, ['id']), routes: ['GET /api/admissions/submission'], run: (a, h) => submissionOut(a, h) }),
  W('submission_save', { title: 'הקלדה או תיקון של טופס', perm: P.manage, icon: 'edit', about: 'הקלדת טופס שהגיע על נייר (formId, applicantId), או תיקון תשובות בטופס קיים (id); submit: לשלוח',
    description: 'הצוות מקליד טופס שהגיע על נייר (בלי id: formId, ואפשר applicantId כדי לצרף לתיק), או מתקן תשובות בטופס קיים (id). answers: { מזהה שאלה: ערך } (null מוחק תשובה). submit: true שולח את הטופס (ואז הוא משויך למועמד). ערך לא תקין מחזיר errors ושום דבר לא נשמר. מזהי השאלות: admission_form_get או admission_submission_get עם edit.',
    input: obj({ id: s('מזהה טופס קיים (לתיקון)'), formId: s('מזהה הטופס (לטופס חדש)'), applicantId: AID, answers: free('{ מזהה שאלה: ערך }'), submit: bool('לשלוח'), season: SEASON }, ['answers']),
    routes: ['POST /api/admissions/submission/save'], body: a => ({ ...pick(a, ['id', 'formId', 'applicantId', 'season']), answers: a.answers, submit: a.submit === true }),
    card: async (a, h) => ({ title: a.id ? 'תיקון תשובות בטופס' : 'הקלדת טופס שהגיע על נייר', icon: 'edit', to: a.applicantId ? await namesOf(h, [a.applicantId]) : undefined,
      fields: [['תשובות', String(Object.keys(a.answers ?? {}).length)], ['לשלוח', a.submit ? 'כן' : 'לא (טיוטה)']] }), done: 'הטופס נשמר' }),
  R('file_get', { title: 'קובץ בתיק', perm: P.any, media: true, about: 'קובץ בתיק או בטופס (תמונה או PDF), לפי מזהה מ־admission_get / admission_submission_get',
    description: `קובץ בתיק של מועמד או בטופס שמולא (מזהה מ־admission_get או admission_submission_get): תמונה או PDF שאפשר לראות. קובץ של שאלה רגישה: לפי ההגדרה. ${SENSITIVE_NOTE}`,
    input: obj({ id: s('מזהה הקובץ') }, ['id']), routes: ['GET /api/admissions/file'], run: (a, h) => fileOut(a, h) }),
  W('file_upload', { title: 'העלאת קובץ לתיק', perm: P.manage, icon: 'upload', about: 'העלאת קובץ: photo (תמונת התיק), attachment, condition, answer (לשאלת קובץ בטופס)',
    description: 'העלאת קובץ בידי הצוות: kind = photo (נהיית התמונה שבתיק) · attachment (מסמך בתיק) · condition (מסמך של תנאי קבלה) · answer (לשאלת קובץ בטופס שמקלידים: submissionId + itemId). dataUrl: "data:image/jpeg;base64,…" (בחיבור: עד כמגה בייט).',
    input: obj({ kind: en('סוג', ['photo', 'attachment', 'condition', 'answer']), applicantId: AID, submissionId: s('מזהה טופס שמולא (ב־answer)'), itemId: s('מזהה השאלה (ב־answer)'), filename: s('שם הקובץ'), dataUrl: s('data URL') }, ['kind', 'dataUrl']),
    routes: ['POST /api/admissions/file'], body: a => pick(a, ['kind', 'applicantId', 'submissionId', 'itemId', 'filename', 'dataUrl']) }),

  // ----------------------------------------------------------------- התאמות, כפילויות וממליצים
  R('match_queue', { name: 'admissions_match_queue', title: 'תורי ההתאמה', perm: P.manage, about: 'טפסים בלי שיוך, רשומות מהמשרד בלי מועמד, חשד לכפילות: עם המועמדים המוצעים והסיבות',
    description: 'תורי ההתאמה: kind = submissions (טפסים, בעיקר המלצות, שלא שויכו) · office (רשומות מהמשרד בלי מועמד) · duplicates (חשד לכפילות). לכל פריט: המועמדים המוצעים, הציון והסיבות (suggestionId לאישור או דחייה).',
    input: obj({ kind: en('התור', ['submissions', 'office', 'duplicates']), season: SEASON, limit: int('כמה (עד 200)', 1, 200) }), routes: ['GET /api/admissions/match/queue'],
    run: async (a, h) => { const r = await h.call('GET /api/admissions/match/queue', { query: { kind: a.kind, season: a.season } }); return { ...r, items: cap(r.items, a.limit ?? 60) }; } }),
  R('match_sources', { title: 'המקורות של תיק', perm: P.view, about: 'כל מה שמשויך לתיק (טפסים, רשומות מהמשרד) ואיך שויך',
    description: 'כל מה שמשויך לתיק של מועמד (שאלונים, המלצות, רשומות מהמשרד), איך כל אחד שויך (אוטומטית, אושר, ידני) ובאיזה ציון, והכפילויות המוצעות.', input: obj({ applicantId: AID }, ['applicantId']),
    ...q('GET /api/admissions/match/sources', a => ({ applicant: a.applicantId })) }),
  R('match_search', { name: 'admissions_match_search', title: 'חיפוש מועמד לשיוך', perm: P.manage, about: 'חיפוש מועמד לשיוך ידני (שם, טלפון, מייל, מספר), עם הציון מול רשומה',
    description: 'חיפוש מועמד לשיוך ידני: q = שם (בסבלנות לשגיאות), טלפון, מייל או מספר פנייה. עם kind (submission / office / duplicate) ו־sourceId: גם הציון והסיבות מול הרשומה.',
    input: obj({ q: s('מה לחפש'), kind: en('סוג הרשומה', ['submission', 'office', 'duplicate']), sourceId: s('מזהה הרשומה'), season: SEASON }, ['q']), ...q('GET /api/admissions/match/search', a => pick(a, ['q', 'kind', 'sourceId', 'season'])) }),
  R('match_compare', { title: 'השוואת רשומה למועמד', perm: P.manage, about: 'רשומה מול מועמד: ציון, סיבות, שדות שונים (לפני שיוך או מיזוג)',
    description: 'השוואה של רשומה (טופס, רשומה מהמשרד, או תיק אחר בחשד לכפילות) מול מועמד: הציון, הסיבות בעברית והשדות ששונים. לפני שיוך ידני או מיזוג.',
    input: obj({ kind: en('סוג הרשומה', ['submission', 'office', 'duplicate']), sourceId: s('מזהה הרשומה'), applicantId: AID }, ['kind', 'sourceId', 'applicantId']),
    ...q('GET /api/admissions/match/compare', a => ({ kind: a.kind, sourceId: a.sourceId, applicant: a.applicantId })) }),
  W('match_confirm', { title: 'זה אותו תלמיד', perm: P.manage, about: 'אישור התאמה מוצעת (suggestionId או suggestionIds)',
    description: 'אישור של התאמה מוצעת ("זה אותו תלמיד"): suggestionId, או suggestionIds לכמה יחד. בכפילות: keepId = התיק שנשאר ו־fields = איזה ערך גובר בכל שדה שונה. addRecommender: להוסיף את הממליץ לרשימה.',
    input: obj({ suggestionId: s('מזהה ההצעה'), suggestionIds: arr('כמה הצעות'), keepId: s('בכפילות: התיק שנשאר'), fields: free('בכפילות: { שדה: "merge" } = הערך של התיק השני גובר'), addRecommender: bool('להוסיף את הממליץ לרשימה') }),
    routes: ['POST /api/admissions/match/confirm'], body: a => { if (!a.suggestionId && !a.suggestionIds?.length) throw fail(400, 'חסר מזהה ההצעה (suggestionId)'); return pick(a, ['suggestionId', 'suggestionIds', 'keepId', 'fields', 'addRecommender']); }, done: 'ההתאמה אושרה' }),
  W('match_reject', { title: 'לא אותו תלמיד', perm: P.manage, about: 'דחיית התאמה מוצעת',
    description: 'דחייה של התאמה מוצעת ("לא אותו תלמיד"): suggestionId או suggestionIds.', input: obj({ suggestionId: s('מזהה ההצעה'), suggestionIds: arr('כמה הצעות') }), routes: ['POST /api/admissions/match/reject'],
    body: a => { if (!a.suggestionId && !a.suggestionIds?.length) throw fail(400, 'חסר מזהה ההצעה (suggestionId)'); return pick(a, ['suggestionId', 'suggestionIds']); } }),
  W('match_link', { title: 'שיוך ידני של רשומה למועמד', perm: P.manage, about: 'שיוך ידני של טופס או רשומה מהמשרד למועמד שנבחר',
    description: 'שיוך ידני: kind = submission (טופס שנשלח) או office (רשומה מהמשרד), sourceId, applicantId = המועמד שנבחר (מ־admissions_match_search).',
    input: obj({ kind: en('סוג הרשומה', ['submission', 'office']), sourceId: s('מזהה הרשומה'), applicantId: AID }, ['kind', 'sourceId', 'applicantId']), routes: ['POST /api/admissions/match/link'], body: a => pick(a, ['kind', 'sourceId', 'applicantId']), done: 'הרשומה שויכה' }),
  W('match_create', { title: 'פתיחת תיק מרשומה', perm: P.manage, about: 'פתיחת תיק חדש מהמלצה או מרשומה של המשרד שאין לה מועמד',
    description: 'פתיחת תיק מועמד חדש מטופס (בעיקר המלצה) או מרשומה של המשרד שאין להם מועמד: kind, sourceId.', input: obj({ kind: en('סוג הרשומה', ['submission', 'office']), sourceId: s('מזהה הרשומה') }, ['kind', 'sourceId']),
    routes: ['POST /api/admissions/match/create'], body: a => pick(a, ['kind', 'sourceId']), done: 'נפתח תיק חדש' }),
  W('match_unlink', { title: 'ניתוק רשומה מתיק', perm: P.manage, destructive: true, icon: 'x', about: 'ניתוק (פיצול) של טופס או רשומה ששויכו בטעות',
    description: 'ניתוק (פיצול) של טופס או רשומה מהמשרד ששויכו בטעות למועמד: kind, sourceId. הרשומה חוזרת לתור ההתאמה.', input: obj({ kind: en('סוג הרשומה', ['submission', 'office']), sourceId: s('מזהה הרשומה') }, ['kind', 'sourceId']),
    routes: ['POST /api/admissions/match/unlink'], body: a => pick(a, ['kind', 'sourceId']), done: 'הרשומה נותקה' }),
  W('merge', { title: 'מיזוג שני תיקים', perm: P.manage, destructive: true, alwaysConfirm: true, icon: 'users', about: 'מיזוג שני תיקים של אותו תלמיד (keepId נשאר, mergeId מתמזג)',
    description: 'מיזוג של שני תיקים שהם אותו תלמיד: keepId = התיק שנשאר, mergeId = התיק שמתמזג לתוכו (הטפסים, הרשומות, התכתובת, ההיסטוריה והקבצים עוברים). fields: { שדה: "merge" } = בשדה הזה הערך של התיק שמתמזג גובר. כדאי להשוות קודם (admission_match_compare).',
    input: obj({ keepId: s('התיק שנשאר'), mergeId: s('התיק שמתמזג'), fields: free('{ שדה: "merge" }') }, ['keepId', 'mergeId']), routes: ['POST /api/admissions/match/merge'], body: a => pick(a, ['keepId', 'mergeId', 'fields']),
    card: async (a, h) => ({ title: 'מיזוג שני תיקים', icon: 'users', to: await namesOf(h, [a.keepId]), fields: [['נשאר', await namesOf(h, [a.keepId]) ?? a.keepId], ['מתמזג לתוכו', await namesOf(h, [a.mergeId]) ?? a.mergeId], ...(a.fields ? [['שדות מהתיק השני', Object.keys(a.fields).join(', ')]] : [])], confirm: 'ממזג' }), done: 'התיקים מוזגו' }),
  W('unmerge', { title: 'ביטול מיזוג', perm: P.manage, destructive: true, alwaysConfirm: true, icon: 'users', about: 'ביטול מיזוג של תיק שמוזג',
    description: 'ביטול מיזוג: התיק שמוזג (id) חוזר להיות תיק נפרד, עם מה שהיה שלו.', input: obj({ id: ID }, ['id']), routes: ['POST /api/admissions/match/unmerge'], body: a => ({ id: String(a.id) }),
    card: async (a, h) => ({ title: 'ביטול מיזוג', icon: 'users', to: await namesOf(h, [a.id]), fields: [], confirm: 'מבטל את המיזוג' }), done: 'המיזוג בוטל' }),
  W('match_rescan', { name: 'admissions_match_rescan', title: 'בדיקה מחדש של ההתאמות', perm: P.manage, idempotent: true, about: 'בדיקה מחדש של כל מה שממתין לשיוך',
    description: 'בדיקה מחדש של כל הטפסים והרשומות שממתינים לשיוך, מול המועמדים של המחזור.', input: obj({ season: SEASON }), routes: ['POST /api/admissions/match/rescan'], body: a => pick(a, ['season']) }),
  R('recommenders_list', { name: 'admissions_recommenders_list', title: 'הממליצים', perm: P.manage, about: 'רשימת הממליצים (ראשי ישיבות): פרטים, כמה המלצות התקבלו, הזמנות פתוחות',
    description: 'רשימת הממליצים: שם, תפקיד, ישיבה, טלפונים ומיילים, מהימן או לא, כמה המלצות התקבלו במחזור וכמה הזמנות פתוחות.', input: obj({ season: SEASON }), ...q('GET /api/admissions/recommenders', a => pick(a, ['season'])) }),
  W('recommender_save', { title: 'ממליץ', perm: P.manage, idempotent: true, about: 'הוספה (בלי id) או עדכון של ממליץ: name, role, yeshiva, phones, emails, trusted, note',
    description: 'הוספה (בלי id) או עדכון (עם id) של ממליץ ברשימה: name, role, yeshiva, phones, emails, trusted (מהימן), note. המלצות שחיכו כי הממליץ לא היה מוכר נבדקות שוב.',
    input: obj({ id: s('מזהה ממליץ קיים'), name: s('שם'), role: s('תפקיד'), yeshiva: s('ישיבה'), phones: arr('טלפונים'), emails: arr('מיילים'), trusted: bool('מהימן'), note: s('הערה') }, ['name']),
    routes: ['POST /api/admissions/recommenders/save'], body: a => pick(a, ['id', 'name', 'role', 'yeshiva', 'phones', 'emails', 'trusted', 'note']) }),
  W('recommender_delete', { title: 'מחיקת ממליץ', perm: P.manage, destructive: true, icon: 'trash', about: 'מחיקת ממליץ (ההזמנות שלו מבוטלות)',
    description: 'מחיקת ממליץ מהרשימה. ההזמנות שלו מבוטלות; ההמלצות שכבר התקבלו נשארות.', input: obj({ id: s('מזהה הממליץ') }, ['id']), routes: ['POST /api/admissions/recommenders/delete'], body: a => ({ id: String(a.id) }) }),
  W('invite_send', { title: 'הזמנה לממליץ', perm: P.manage, openWorld: true, icon: 'send', about: 'הזמנה לממליץ עם רשימת תלמידים (send: { channel } שולח לו את הקישור)',
    description: 'הזמנה לממליץ: קישור אישי עם רשימת התלמידים שמבקשים ממנו המלצה עליהם (applicantIds, עד 200, מאותו מחזור), ל־30 יום. send: { channel: sms / whatsapp / email, address } שולח לו את הקישור מיד; בלי send רק מחזיר את הקישור והנוסח.',
    input: obj({ recommenderId: s('מזהה הממליץ'), applicantIds: idsOf('מזהי המועמדים'), note: s('הערה'), send: obj({ channel: en('ערוץ', ['sms', 'whatsapp', 'email']), address: s('כתובת מהרשימה של הממליץ') }, ['channel']) }, ['recommenderId', 'applicantIds']),
    routes: ['POST /api/admissions/invite'], body: a => pick(a, ['recommenderId', 'applicantIds', 'note', 'send']),
    card: async (a, h) => ({ title: 'הזמנה לממליץ', icon: 'send', to: a.recommenderId, fields: [['תלמידים', await namesOf(h, a.applicantIds) ?? '—'], ['שליחה', a.send?.channel ? CHANNEL_LABEL[a.send.channel] ?? a.send.channel : 'בלי שליחה (רק קישור)']], confirm: a.send?.channel ? 'שולח' : 'מאשר' }) }),
  W('invite_link', { title: 'קישור חדש להזמנה', perm: P.manage, openWorld: true, about: 'קישור חדש להזמנה קיימת (הקודם מפסיק לעבוד), ואפשר לשלוח',
    description: 'קישור חדש להזמנה קיימת (את הקודם אי אפשר להציג שוב, והוא מפסיק לעבוד), ל־30 יום נוספים. send: { channel, address } שולח אותו.', input: obj({ id: s('מזהה ההזמנה'), send: obj({ channel: en('ערוץ', ['sms', 'whatsapp', 'email']), address: s('כתובת') }, ['channel']) }, ['id']),
    routes: ['POST /api/admissions/invite/link'], body: a => pick(a, ['id', 'send']) }),
  W('invite_revoke', { title: 'ביטול הזמנה', perm: P.manage, destructive: true, icon: 'x', about: 'ביטול הזמנה (הקישור מפסיק לעבוד)',
    description: 'ביטול הזמנה לממליץ: הקישור מפסיק לעבוד מיד.', input: obj({ id: s('מזהה ההזמנה') }, ['id']), routes: ['POST /api/admissions/invite/revoke'], body: a => ({ id: String(a.id) }) }),
  R('invites_list', { name: 'admissions_invites_list', title: 'ההזמנות לממליצים', perm: P.manage, about: 'ההזמנות: למי, על אילו תלמידים, כמה כבר הומלצו, מצב',
    description: 'ההזמנות לממליצים במחזור: הממליץ, התלמידים ומי מהם כבר קיבל המלצה, מתי נפתחה לאחרונה, ומצב (פתוחה, הושלמה, פג תוקף, בוטלה).', input: obj({ season: SEASON }), ...q('GET /api/admissions/invites', a => pick(a, ['season'])) }),
  R('invite_plan', { name: 'admissions_invite_plan', title: 'בקשת המלצות לפי ישיבה', perm: P.manage, about: 'מי בלי המלצה, מקובצים לפי ישיבה, עם הממליץ המתאים',
    description: 'בקשת המלצות לפי ישיבה: המועמדים שאין להם המלצה, מקובצים לפי הישיבה שכתבו, עם הממליץ המתאים מהרשימה ומי כבר בהזמנה פתוחה.', input: obj({ season: SEASON }), ...q('GET /api/admissions/invite/plan', a => pick(a, ['season'])) }),
  R('import_parse', { name: 'admissions_import_parse', title: 'קריאת גיליון טפסים לייבוא', perm: P.manage, about: 'קריאת גיליון של טפסים שמולאו (sheetUrl או dataUrl) לטופס formId: עמודות, התאמה מוצעת ותצוגה',
    description: 'ייבוא טפסים שמולאו בגיליון (שלב 1, לא שומר דבר): sheetUrl = קישור לגיליון Google, או dataUrl של xlsx / csv; formId = הטופס שאליו מייבאים. מחזיר importId, העמודות, ההתאמה המוצעת לשאלות ותצוגה של השורות הראשונות.',
    input: obj({ formId: s('מזהה הטופס'), sheetUrl: s('קישור לגיליון Google'), dataUrl: s('data URL של xlsx / csv'), dateOrder: en('סדר התאריכים בגיליון', ['dmy', 'mdy']) }, ['formId']), routes: ['POST /api/admissions/import/parse'],
    run: async (a, h) => { const r = await h.call('POST /api/admissions/import/parse', { body: pick(a, ['formId', 'sheetUrl', 'dataUrl', 'dateOrder']) }); return { ...r, sample: cap(r.sample, 3) }; } }),
  R('import_preview', { name: 'admissions_import_preview', title: 'תצוגה של ייבוא', perm: P.manage, about: 'תצוגה של הייבוא לפי התאמת עמודות (mapping), בלי לשמור',
    description: 'ייבוא, שלב 2 (לא שומר דבר): התצוגה לפי mapping = { מספר עמודה: מזהה שאלה }, כמה אזהרות וכמה שורות בלי שם.', input: obj({ importId: s('מזהה הייבוא'), mapping: free('{ עמודה: שאלה }'), dateOrder: en('סדר התאריכים', ['dmy', 'mdy']) }, ['importId']),
    routes: ['POST /api/admissions/import/preview'], run: (a, h) => h.call('POST /api/admissions/import/preview', { body: pick(a, ['importId', 'mapping', 'dateOrder']) }) }),
  W('import_run', { name: 'admissions_import_run', title: 'ייבוא טפסים', perm: P.manage, about: 'הרצת הייבוא: כל שורה נהיית טופס ומשויכת למועמד',
    description: 'ייבוא, שלב 3: כל שורה בגיליון נהיית טופס שמולא (source: import) ומשויכת למועמד לפי ההתאמה הרגילה. mapping, season, dateOrder, announce = לשלוח את ההודעה האוטומטית של "הטופס התקבל". קובץ גדול ממשיך ברקע (admissions_import_job).',
    input: obj({ importId: s('מזהה הייבוא'), mapping: free('{ עמודה: שאלה }'), season: SEASON, dateOrder: en('סדר התאריכים', ['dmy', 'mdy']), announce: bool('הודעה אוטומטית למועמדים') }, ['importId']),
    routes: ['POST /api/admissions/import/run'], body: a => pick(a, ['importId', 'mapping', 'season', 'dateOrder', 'announce']), done: 'הייבוא התחיל' }),
  W('import_stop', { name: 'admissions_import_stop', title: 'עצירת ייבוא', perm: P.manage, about: 'עצירת ייבוא שרץ ברקע (מה שיובא נשאר)',
    description: 'עצירה של ייבוא שרץ ברקע. מה שכבר יובא נשאר.', input: obj({ id: s('מזהה הייבוא (job)') }, ['id']), routes: ['POST /api/admissions/import/stop'], body: a => ({ id: String(a.id) }) }),
  R('import_job', { name: 'admissions_import_job', title: 'מצב ייבוא', perm: P.manage, about: 'מצב ייבוא שרץ: כמה נוצרו, כמה דולגו, אזהרות',
    description: 'מצב של ייבוא שרץ או הסתיים: כמה שורות, כמה נוצרו, דולגו, כפולות, נכשלו, ואזהרות.', input: obj({ id: s('מזהה הייבוא (job)') }, ['id']), ...q('GET /api/admissions/import/job', a => ({ id: a.id })) }),

  // ----------------------------------------------------------------- תכתובת
  R('thread', { title: 'התכתובת עם מועמד', perm: P.view, about: 'כל התכתובת עם מועמד בשרשור אחד (מייל, סמס, וואטסאפ, האתר, הערות)',
    description: 'כל התכתובת עם מועמד בשרשור אחד, מהישן לחדש: מייל, סמס, וואטסאפ, הודעות מהאתר והערות פנימיות, עם מי כתב ומתי, וממתי הוא ממתין לתשובה שלנו.', input: obj({ id: ID, fresh: bool('לקרוא מחדש מהתיבות') }, ['id']), routes: ['GET /api/admissions/thread'],
    run: async (a, h) => { const t = await h.call('GET /api/admissions/thread', { query: { id: a.id, fresh: a.fresh ? '1' : undefined } }); const items = t.items ?? t.thread ?? []; return { waitingSince: t.waitingSince ?? null, total: items.length, messages: items.slice(-80).map(m => ({ ...m, body: cut(m.body, 3000) })) }; } }),
  R('waiting_list', { name: 'admissions_waiting_list', title: 'ממתינים לתשובה שלנו', perm: P.view, about: 'מי ממתין לתשובה שלנו, ממתי, וההודעה האחרונה',
    description: 'ממתינים לתשובה שלנו, הארוך ביותר ראשון: מי, כמה ימים ושעות, ההודעה האחרונה, והאחראי. who = mine / none / מזהה משתמש; late: רק מי שעבר את זמן התגובה; q = חיפוש.',
    input: obj({ who: s('mine / none / מזהה משתמש'), late: bool('רק מאחרים'), q: s('חיפוש') }), routes: ['GET /api/admissions/message/waiting'],
    run: async (a, h) => { const r = await h.call('GET /api/admissions/message/waiting', { query: { who: a.who, late: a.late ? '1' : undefined, q: a.q } }); return { ...r, rows: cap(r.rows, 150) }; } }),
  R('outbox', { name: 'admissions_outbox', title: 'הודעות יוצאות', perm: P.view, about: 'מה נשלח, מה נכשל ולמה',
    description: 'ההודעות היוצאות: מה נשלח, מה נכשל ולמה, מה עוד ממתין. status = all / failed / queued / sent; batch = מזהה של שליחה לרבים.', input: obj({ status: en('מצב', ['all', 'failed', 'queued', 'sent']), batch: s('מזהה שליחה') }),
    routes: ['GET /api/admissions/message/outbox'], run: async (a, h) => { const r = await h.call('GET /api/admissions/message/outbox', { query: pick(a, ['status', 'batch']) }); return { ...r, rows: cap(r.rows, 150) }; } }),
  R('message_batch', { name: 'admissions_message_batch', title: 'מצב שליחה לרבים', perm: P.view, about: 'מצב שליחה לרבים שממשיכה ברקע',
    description: 'מצב של שליחה לרבים שממשיכה ברקע (batchId מתשובת השליחה): כמה נשלחו, נכשלו וממתינים.', input: obj({ id: s('מזהה השליחה') }, ['id']), ...q('GET /api/admissions/message/batch', a => ({ id: a.id })) }),
  R('message_people', { name: 'admissions_message_people', title: 'חיפוש נמענים', perm: P.view, about: 'חיפוש קל של מועמדים (q) או שמות לפי מזהים (ids)',
    description: 'חיפוש קל של מועמדים במחזור הנוכחי (q: שם, ישיבה, מספר, טלפון, מייל), או השמות של מועמדים לפי ids (מופרדים בפסיק).', input: obj({ q: s('חיפוש'), ids: s('מזהים מופרדים בפסיק') }), ...q('GET /api/admissions/message/people', a => pick(a, ['q', 'ids'])) }),
  R('message_config_get', { name: 'admissions_message_config_get', title: 'הגדרות התכתובת', perm: P.view, about: 'מה מחובר (מייל, סמס, וואטסאפ), התבנית לוואטסאפ, הצוות והאחראים',
    description: 'הגדרות התכתובת: אילו ערוצים מחוברים (מייל, סמס, וואטסאפ), התבנית שעוטפת וואטסאפ מחוץ לחלון 24 השעות, הצוות (staff: מזהים ושמות), והאחראים שמקבלים את המשימה היומית.', input: obj({}), ...q('GET /api/admissions/message/config') }),
  W('message_config_save', { name: 'admissions_message_config_save', title: 'שינוי הגדרות התכתובת', perm: P.manage, destructive: true, alwaysConfirm: true, idempotent: true, icon: 'settings', about: 'שינוי הגדרות התכתובת: waTemplate, slaUsers',
    description: 'שינוי הגדרות התכתובת: waTemplate = { name, language } תבנית וואטסאפ מאושרת (או null), slaUsers = מזהי האחראים שמקבלים משימה יומית על מי שממתין יותר מדי.',
    input: obj({ waTemplate: { type: ['object', 'null'], description: '{ name, language } או null' }, slaUsers: arr('מזהי האחראים') }), routes: ['POST /api/admissions/message/config'], body: a => pick(a, ['waTemplate', 'slaUsers']) }),
  W('message_send_bulk', { name: 'admissions_message_send_bulk', title: 'שליחת הודעה לרבים', perm: P.manage, destructive: true, openWorld: true, ai: false, icon: 'send', about: 'שליחה לרבים',
    description: 'שליחת הודעה (מייל, סמס או וואטסאפ) לרבים בבת אחת (עד 500), בנוסח חופשי או לפי תבנית, ורישום שלה בתכתובת של כל מועמד. נשלח באמת ומיד: חובה לבדוק קודם עם admission_message_preview ולקבל אישור מפורש מהמשתמש על מספר ההודעות והערוץ. ids, text או templateId, subject, channel (auto / email / sms / whatsapp), to (reach / student / parents / all / verified).',
    input: obj({ ids: IDS, text: s('הנוסח'), templateId: s('מזהה תבנית'), subject: s('נושא (במייל)'), channel: en('ערוץ', CHANNELS), to: en('אל מי', AUDIENCES), idempotencyKey: s('מזהה ייחודי (UUID) לשליחה הזו, כדי שלא תישלח פעמיים') }, ['ids']),
    routes: ['POST /api/admissions/message/send'], body: a => ({ ...messageBody(a), batchId: a.idempotencyKey ?? randomUUID() }) }),
  W('message_retry', { title: 'ניסיון חוזר להודעה שנכשלה', perm: P.manage, openWorld: true, icon: 'send', about: 'שליחה חוזרת של הודעות שנכשלו (מזהי הודעות מ־admissions_outbox)',
    description: 'ניסיון חוזר להודעות שנכשלו (ids = מזהי ההודעות מ־admissions_outbox): אותה הודעה, לאותה כתובת, אם היא עדיין רשומה בתיק.', input: obj({ ids: arr('מזהי ההודעות', { type: 'integer' }, { minItems: 1, maxItems: 500 }) }, ['ids']),
    routes: ['POST /api/admissions/message/retry'], body: a => ({ ids: a.ids.map(Number) }) }),
  W('message_handled', { title: 'לא דורש תשובה', perm: P.manage, idempotent: true, about: '"לא דורש תשובה": מסיר ממתינים לתשובה (applicantId = כל ההודעות, messageId = אחת)',
    description: '"לא דורש תשובה": מסיר את "ממתין לתשובה שלנו". applicantId = כל ההודעות הפתוחות של המועמד, או messageId = הודעה אחת.', input: obj({ applicantId: AID, messageId: int('מזהה הודעה נכנסת', 1) }),
    routes: ['POST /api/admissions/message/handled'], body: a => { if (!a.applicantId && !a.messageId) throw fail(400, 'חסר מועמד או הודעה'); return a.applicantId ? { applicantId: String(a.applicantId) } : { id: Number(a.messageId) }; } }),
  W('message_waiting_set', { title: 'ממתין לתשובה שלנו', perm: P.manage, about: 'סימון ידני "ממתין לתשובה שלנו" (למשל אחרי שיחה שבה הבטחנו לחזור)',
    description: 'סימון ידני של מועמד כ"ממתין לתשובה שלנו" (למשל אחרי שיחת טלפון שבה הבטחנו לחזור). since: ממתי (ברירת מחדל: עכשיו).', input: obj({ applicantId: AID, since: s('ממתי (תאריך ושעה ISO)') }, ['applicantId']),
    routes: ['POST /api/admissions/message/waiting'], body: a => pick(a, ['applicantId', 'since']) }),
  W('message_note_add', { title: 'הערה פנימית בתכתובת', perm: P.manage, icon: 'edit', about: 'הערה פנימית בתוך התכתובת (לא נשלחת)',
    description: 'הערה פנימית בתוך התכתובת של מועמד (לא נשלחת לאיש).', input: obj({ id: ID, text: s('ההערה') }, ['id', 'text']), routes: ['POST /api/admissions/message/note'],
    body: a => ({ id: String(a.id), text: String(a.text ?? '') }), card: async (a, h) => ({ title: 'הערה פנימית בתכתובת', icon: 'edit', to: await namesOf(h, [a.id]), fields: [], text: String(a.text ?? ''), editable: true }), done: 'ההערה נשמרה' }),
  W('message_remind', { name: 'admissions_message_remind', title: 'משימה לאחראים עכשיו', perm: P.manage, about: 'הרצה מיידית של המשימה היומית לאחראים על מי שממתין יותר מדי',
    description: 'הרצה מיידית של המשימה היומית לאחראים: לכל אחראי משימה עם המועמדים שממתינים לתשובה יותר מזמן התגובה (אחרת היא רצה לבד פעם ביום).', input: obj({}), routes: ['POST /api/admissions/message/remind'], body: () => ({}) }),
  W('template_save', { title: 'תבנית הודעה', perm: P.manage, idempotent: true, icon: 'edit', about: 'הוספה (בלי id) או עדכון של תבנית הודעה',
    description: 'הוספה (בלי id) או עדכון (עם id) של תבנית הודעה למועמדים: title, trigger (השלב), channels, subject, body (עם שדות בסוגריים מסולסלים, ראה admission_templates_list), auto (שליחה אוטומטית באירוע), active, sort.',
    input: obj({ id: s('מזהה תבנית קיימת'), title: s('שם'), trigger: s('השלב'), channels: arr('ערוצים', { type: 'string', enum: ['email', 'sms', 'whatsapp'] }), subject: s('נושא'), body: s('הנוסח'), auto: bool('שליחה אוטומטית'), active: bool('פעילה'), sort: int('סדר', 0, 99999) }),
    routes: ['POST /api/admissions/templates/save'], body: a => pick(a, ['id', 'title', 'trigger', 'channels', 'subject', 'body', 'auto', 'active', 'sort']) }),
  W('template_delete', { title: 'מחיקת תבנית', perm: P.manage, destructive: true, icon: 'trash', about: 'מחיקת תבנית הודעה',
    description: 'מחיקה של תבנית הודעה.', input: obj({ id: s('מזהה התבנית') }, ['id']), routes: ['POST /api/admissions/templates/delete'], body: a => ({ id: String(a.id) }) }),
  W('templates_defaults', { name: 'admissions_templates_defaults', title: 'החזרת תבניות ברירת המחדל', perm: P.manage, idempotent: true, about: 'החזרת תבניות ברירת המחדל שנמחקו (מה שנערך לא נדרס)',
    description: 'החזרת תבניות ברירת המחדל שנמחקו. תבניות שנערכו לא נדרסות.', input: obj({}), routes: ['POST /api/admissions/templates/defaults'], body: () => ({}) }),

  // ----------------------------------------------------------------- המשרד הגשמי והאיגוד
  W('office_settings_save', { name: 'admissions_office_settings_save', title: 'שינוי החיבור למשרד הגשמי', perm: P.manage, destructive: true, alwaysConfirm: true, idempotent: true, icon: 'settings', about: 'בחירת אופן החיבור למשרד ופרטיו (בלי כתובת ומפתח)',
    description: 'הגדרות החיבור למשרד הגשמי: adapter (none / file / endpoint), sheetUrl (גיליון־מראה), year (שמונה ספרות, למשל 20272028), dateOrder (mdy / dmy), behind (מה מאחורי הכתובת). הכתובת והמפתח של נקודת הגישה נקבעים רק במסך, בידי אדמין.',
    input: obj({ adapter: en('אופן החיבור', ['none', 'file', 'endpoint', 'demo']), sheetUrl: s('קישור לגיליון Google'), year: s('שנת הלימודים במשרד'), dateOrder: en('סדר התאריכים', ['mdy', 'dmy']), behind: s('מה מאחורי הכתובת') }),
    routes: ['POST /api/admissions/office/settings'], body: a => pick(a, ['adapter', 'sheetUrl', 'year', 'dateOrder', 'behind']) }),
  R('office_test', { name: 'admissions_office_test', title: 'בדיקת החיבור למשרד', perm: P.manage, openWorld: true, about: 'בדיקת החיבור למשרד (ping), בלי לשנות דבר',
    description: 'בדיקת החיבור למשרד הגשמי (ping): לא משנה דבר. תקלה חוזרת כתשובה.', input: obj({}), routes: ['POST /api/admissions/office/test'], run: (a, h) => h.call('POST /api/admissions/office/test', { body: {} }) }),
  W('office_sync', { name: 'admissions_office_sync', title: 'סנכרון מהמשרד הגשמי', perm: P.manage, idempotent: true, openWorld: true, icon: 'refresh', about: 'קריאה עכשיו של הרשומות מהמשרד (קריאה בלבד מהמשרד)',
    description: 'סנכרון עכשיו: קורא את הרשומות מהמשרד הגשמי (קריאה בלבד מהמשרד), משייך אותן למועמדים, ומחזיר דוח (חדשות, שהשתנו, שדות רגישים שנזרקו).', input: obj({}), routes: ['POST /api/admissions/office/sync'], body: () => ({}) }),
  W('office_upload', { name: 'admissions_office_upload', title: 'קליטת קובץ מהמשרד', perm: P.manage, about: 'קובץ ייצוא או גיליון־מראה של המשרד: בלי commit תצוגה בלבד, עם commit נקלט',
    description: 'קובץ ייצוא של פורטל המשרד (dataUrl של xlsx / csv) או קישור לגיליון־מראה (sheetUrl). בלי commit: תצוגה מקדימה והתאמת עמודות, ושום דבר לא נשמר. commit: true: הרשומות נקלטות. mapping: { עמודה: שדה }; dateOrder; keepAdapter.',
    input: obj({ sheetUrl: s('קישור לגיליון'), dataUrl: s('data URL'), mapping: free('{ עמודה: שדה }'), dateOrder: en('סדר התאריכים', ['mdy', 'dmy']), commit: bool('לקלוט'), keepAdapter: bool('להשאיר את אופן החיבור') }),
    routes: ['POST /api/admissions/office/upload'], body: a => pick(a, ['sheetUrl', 'dataUrl', 'mapping', 'dateOrder', 'commit', 'keepAdapter']) }),
  R('office_records', { name: 'admissions_office_records', title: 'הרשומות מהמשרד', perm: P.manage, about: 'כל הרשומות מהמשרד: שיוך למועמד, המצב אצלם מול אצלנו, רשימות החריגים',
    description: 'כל הרשומות מהמשרד הגשמי במחזור: השיוך למועמד, המצב אצלם מול המצב אצלנו, ורשימות החריגים (התקבלו אצלנו ולא סומנו שם, מסומנים שם ואצלנו לא הוחלט, בלי שאלון, בלי מועמד).',
    input: obj({ season: SEASON, limit: int('כמה (עד 500)', 1, 500) }), routes: ['GET /api/admissions/office/records'],
    run: async (a, h) => { const r = await h.call('GET /api/admissions/office/records', { query: pick(a, ['season']) }); return { ...r, rows: (r.rows ?? []).slice(0, a.limit ?? 200).map(briefRecordRow), notRegistered: cap(r.notRegistered, 200) }; } }),
  W('office_use_photo', { title: 'התמונה מהמשרד לתיק', perm: P.manage, about: 'התמונה מהמשרד נהיית תמונת התיק (replace: להחליף קיימת)',
    description: 'התמונה שהמועמד העלה במשרד הגשמי נהיית התמונה שבתיק. replace: true מחליף תמונה קיימת.', input: obj({ applicantId: AID, recordId: s('מזהה הרשומה (אם יש כמה)'), replace: bool('להחליף קיימת') }, ['applicantId']),
    routes: ['POST /api/admissions/office/use-photo'], body: a => ({ applicant: String(a.applicantId), ...(a.recordId ? { record: String(a.recordId) } : {}), ...(a.replace === true ? { replace: true } : {}) }) }),
  // סימון Accepted במשרד: לעולם לא מבוצע מהחיבור או מהעוזר עצמם. בשניהם נוצר כרטיס אישור במערכת (תמיד, גם כשבקשת האישור כבויה),
  // ורק לחיצה של מנהל קבלה על "מאשר" שם שולחת למשרד, בשמו, ונרשמת ביומן. ב־MCP: mcpPending (לא קורא לנתיב בכלל).
  W('office_accept', { title: 'סימון Accepted במשרד הגשמי', perm: P.manage, alwaysConfirm: true, mcpPending: true, icon: 'send', about: 'סימון Accepted במשרד הגשמי: כרטיס אישור במערכת, ונשלח למשרד רק אחרי לחיצה של מנהל על "מאשר"',
    description: 'בקשה לסמן Accepted במערכת של המשרד הגשמי למועמדים שהתקבלו אצלנו (עד 50). הכלי לא שולח דבר למשרד: הוא יוצר במערכת הרישום כרטיס אישור עם שם כל תלמיד, ורק לחיצה של מנהל קבלה על "מאשר" שם שולחת למשרד, בשמו (אי אפשר לבטל את זה מהמערכת; לא חוזרים על ניסיון שנכשל). רק מי שההחלטה שלו "התקבל" או "בתנאי" ויש לו רשומה במשרד שעוד לא מסומנת. אחרי הקריאה אמור למשתמש שנוצר כרטיס, ואיפה הוא (link).',
    input: obj({ ids: idsOf('מזהי המועמדים (עד 50)'), note: s('הערה') }, ['ids']), routes: ['POST /api/admissions/office/accept'],
    body: a => { if (a.ids.length > 50) throw fail(400, 'אפשר לסמן עד 50 מועמדים בפעם אחת'); return { ids: a.ids.map(String), note: a.note ? String(a.note) : '', confirm: true }; },
    card: async (a, h) => {
      const names = await allNames(h, a.ids);
      return { title: 'סימון Accepted במשרד הגשמי', icon: 'send', to: names.join(', '), fields: [['מספר תלמידים', String(names.length)], ...names.map((n, i) => [`${i + 1}`, n]), ['שים לב', 'נשלח למערכת של המשרד. אי אפשר לבטל את זה מכאן.'], ...(a.note ? [['הערה', String(a.note)]] : [])],
        confirm: 'מסמן במשרד', perm: MANAGE };
    }, done: 'נשלח למשרד' }),
  R('live_links', { name: 'admissions_live_links', title: 'הקישורים לרשימה החיה', perm: P.manage, about: 'הקישורים לרשימה החיה של האיגוד או המשרד: מתי נוצרו, עד מתי בתוקף, כמה נפתחו (בלי המפתחות)',
    description: 'הקישורים לרשימה החיה (המאושרים לשיבוץ) שנמסרו לאיגוד או למשרד: audience = union / office; לכל קישור: שם, מי יצר ומתי, עד מתי בתוקף, מתי נפתח לאחרונה וכמה פעמים, ומצב (active / expired / revoked). המפתחות עצמם אינם נשמרים ואינם מוחזרים. קישור חדש יוצרים רק במסך, כדי שהקישור הסודי לא יישאר בשיחה.',
    input: obj({ audience: en('למי', ['union', 'office']) }), ...q('GET /api/admissions/live/links', a => pick(a, ['audience'])) }),
  W('live_revoke', { name: 'admissions_live_revoke', title: 'ביטול קישור לרשימה החיה', perm: P.manage, destructive: true, idempotent: true, icon: 'x', about: 'ביטול קישור לרשימה החיה (מהרגע הזה הוא לא עובד)',
    description: 'ביטול של קישור לרשימה החיה (id מ־admissions_live_links): מהרגע הזה הקישור לא עובד, ומי שקיבל אותו צריך קישור חדש מהמסך.', input: obj({ id: s('מזהה הקישור') }, ['id']),
    routes: ['POST /api/admissions/live/revoke'], body: a => ({ id: String(a.id) }) }),
  W('union_report', { name: 'admissions_union_report', title: 'דווח לאיגוד', perm: P.manage, idempotent: true, about: '"דווח לאיגוד" למועמדים שנבחרו (undo: ביטול)',
    description: '"דווח לאיגוד": חותמת לכל מועמד ברשימה, והדיווח נשמר (מי, מתי, על מי) כדי שיהיה ידוע מה השתנה מאז. undo: true מסיר את החותמת.', input: obj({ ids: IDS, undo: bool('ביטול') }, ['ids']),
    routes: ['POST /api/admissions/union/report'], body: a => ({ ids: a.ids.map(String), ...(a.undo === true ? { undo: true } : {}) }) }),

  // ----------------------------------------------------------------- הגדרות המודול
  R('settings_get', { name: 'admissions_settings_get', title: 'הגדרות קבלת התלמידים', perm: P.any, about: 'ההגדרות של המודול והמחזורים, ומה המשתמש רשאי',
    description: 'ההגדרות של קבלת התלמידים: המחזורים והמחזור הנוכחי, אישור אוטומטי לשיבוץ, מתי מועמד נפתח כתלמיד, זמן התגובה, מה המועמד רואה באזור האישי, תקרת הסמס, ספי ההתאמה; ומה המשתמש רשאי לעשות.', input: obj({}), ...q('GET /api/admissions/me') }),
  W('settings_save', { name: 'admissions_settings_save', title: 'שינוי הגדרות קבלת התלמידים', perm: P.manage, destructive: true, alwaysConfirm: true, idempotent: true, icon: 'settings', about: 'שינוי הגדרות המודול (רק מה שמשתנה)',
    description: 'שינוי הגדרות קבלת התלמידים. settings: רק מה שמשתנה, מתוך: season, seasons [{ id, title, kvutzaYear }], autoApprove, handover (manual / arrived / approved), slaDays, slaRemind, recommendationDays, showStatusToApplicant, showDecisionToApplicant, sensitiveAnswers, smsDailyCap, matchAuto, matchSuggest, publicSite (maintenance = האתר הציבורי סגור לכולם / staff = לצוות בלבד / pilot = הצוות, רשימת הפיילוט ומי שהוזמן / open = פתוח לכולם), publicPilot ו־publicBlocked (מיילים וטלפונים), publicClosedAllow (מי עוד מקבל קוד כשהאתר סגור: מיילים וטלפונים). קרא קודם admissions_settings_get.',
    input: obj({ settings: free('ההגדרות שמשתנות') }, ['settings']), routes: ['POST /api/admissions/settings'], body: a => ({ settings: a.settings }),
    card: async a => ({ title: 'שינוי הגדרות קבלת התלמידים', icon: 'settings', fields: Object.entries(a.settings ?? {}).slice(0, 12).map(([k, v]) => [k, show(v)]) }) }),
];
for (const e of ACTIONS) {
  e.name ??= `admission_${e.key}`;
  e.routes ??= e.route ? [e.route] : [];
}

// ===== עזרים לכלים המיוחדים =====
function scanAssignments(a) {
  const list = Array.isArray(a.assignments) && a.assignments.length ? a.assignments : a.fileId ? [{ fileId: a.fileId, applicantId: a.applicantId ?? null }] : [];
  if (!list.length) throw fail(400, 'חסר מה לשייך: fileId ו־applicantId, או assignments');
  if (list.length > 40) throw fail(400, 'אפשר עד 40 שיוכים בבת אחת');
  return list.map(x => { if (!x?.fileId) throw fail(400, 'בכל שיוך צריך fileId'); return { fileId: String(x.fileId), applicantId: x.applicantId == null || x.applicantId === '' ? null : String(x.applicantId) }; });
}
async function scanCard(a, h) {
  const list = scanAssignments(a);
  let rows = [], tray = [];
  try { const r = await h.call('GET /api/admissions/assembly/list', { query: { all: '1' } }); rows = r.rows ?? []; tray = r.tray ?? []; } catch { /* בלי שמות */ }
  const nameOf = id => { const x = rows.find(r => r.id === id); return x ? `${applicantName(x)}${x.no ? ` (${x.no})` : ''}` : id; };
  const fileOf = id => tray.find(f => f.id === id)?.filename ?? id;
  return { title: list.length === 1 ? 'שיוך טופס היכרות סרוק' : `שיוך ${list.length} טופסי היכרות סרוקים`, icon: 'check',
    fields: list.slice(0, 20).map(x => [fileOf(x.fileId), x.applicantId ? nameOf(x.applicantId) : 'חזרה למגש']).concat(list.length > 20 ? [['ועוד', String(list.length - 20)]] : []), confirm: 'מאשר ומשייך' };
}
async function unassignedScans(a, h) {
  const r = await h.call('GET /api/admissions/assembly/list', { query: { season: a.season, all: '1' } });
  const person = x => ({ applicantId: x.id, no: x.no, name: applicantName(x), nickname: x.nickname || undefined, yeshiva: x.yeshiva || undefined });
  const accepted = (r.rows ?? []).filter(x => x.accepted && !x.introFile);
  return { season: r.season, howTo: SCAN_HOWTO,
    scans: (r.tray ?? []).map(f => ({ fileId: f.id, filename: f.filename, uploadedAt: f.createdAt, mime: f.mime, size: f.size, readable: String(f.mime).startsWith('image/') ? 'image' : f.mime === 'application/pdf' ? 'pdf' : 'other' })),
    attendedWithoutForm: (r.rows ?? []).filter(x => x.assemblyAt && !x.introFile).map(person),
    acceptedNotMarkedAttended: accepted.filter(x => !x.assemblyAt).slice(0, 400).map(person),
    counts: r.counters ?? undefined };
}
async function scanImages(a, h) {
  const ids = [...new Set([...(a.id ? [a.id] : []), ...(Array.isArray(a.ids) ? a.ids : [])].map(String).filter(Boolean))];
  if (!ids.length) throw fail(400, 'חסר מזהה הסריקה (id)');
  if (ids.length > 6) throw fail(400, 'אפשר עד 6 סריקות בקריאה אחת');
  const items = [];
  for (const id of ids) {
    const link = `${h.origin}/api/admissions/assembly/scan?id=${encodeURIComponent(id)}`;
    try { const f = await h.call('GET /api/admissions/assembly/scan', { query: { id }, raw: true }); items.push({ label: `סריקה ${id}`, filename: f.filename, mime: f.type, bytes: f.raw, link }); }
    catch (error) { if (ids.length === 1 || !error.status || error.status >= 500) throw error; items.push({ label: `סריקה ${id}`, error: error.message, link }); }
  }
  return media(h, ids.length === 1 ? 'טופס היכרות סרוק' : `${ids.length} טופסי היכרות סרוקים`, items, { ids });
}
async function submissionOut(a, h) {
  const r = await h.call('GET /api/admissions/submission', { query: { id: a.id, edit: a.edit ? '1' : undefined } });
  const open = await sensitiveOk(h);
  const secret = new Set((r.answers ?? []).filter(x => x.sensitive).map(x => x.id));
  const out = { submission: r.submission, form: r.form, answers: briefAnswers(r.answers, open), files: r.files, contacts: r.contacts, ...(secret.size && !open ? { note: SENSITIVE_NOTE } : {}) };
  if (r.definition) {
    out.definition = r.definition;
    out.values = Object.fromEntries(Object.entries(r.values ?? {}).map(([k, v]) => [k, secret.has(k) && !open ? 'מוסתר (שאלה רגישה)' : v]));
    for (const item of r.definition.items ?? []) if (item.sensitive && !open && out.values[item.id] !== undefined) out.values[item.id] = 'מוסתר (שאלה רגישה)';
  }
  if (!open) out.files = (r.files ?? []).filter(f => !(r.definition?.items ?? []).some(i => i.id === f.itemId && i.sensitive));
  return out;
}
/** האם קובץ שייך לשאלה רגישה (לפי ההגדרה שבה מולא הטופס). בלי גישה למסד: כל קובץ של תשובה נחשב רגיש. */
async function sensitiveFile(h, id) {
  if (!h.db) return 'unknown';
  const row = (await h.db.query('SELECT kind, submission_id, question_id FROM adm_files WHERE id = $1', [String(id)])).rows[0];
  if (!row || row.kind !== 'answer' || !row.question_id || !row.submission_id) return false;
  const sub = (await h.db.query('SELECT form_id, form_version FROM adm_submissions WHERE id = $1', [row.submission_id])).rows[0];
  const def = sub ? await definitionFor(h.db, sub.form_id, sub.form_version) : null;
  return !!itemById(def, row.question_id)?.sensitive;
}
async function fileOut(a, h) {
  const flag = await sensitiveFile(h, a.id);
  if (flag && !(await sensitiveOk(h))) throw fail(403, `הקובץ הזה שייך לשאלה רגישה. ${SENSITIVE_NOTE}`);
  const f = await h.call('GET /api/admissions/file', { query: { id: a.id }, raw: true });
  return media(h, 'קובץ מהתיק', [{ label: 'הקובץ', filename: f.filename, mime: f.type, bytes: f.raw, link: `${h.origin}/api/admissions/file?id=${encodeURIComponent(a.id)}` }], { id: a.id });
}

// ===== תיק מועמד (משותף לכלי הוותיק של MCP ושל העוזר) =====
async function getCard(h, id, { history = 30, messages = 30 } = {}) {
  const r = await h.call('GET /api/admissions/applicant', { query: { id } });
  const open = await sensitiveOk(h);
  const out = { applicant: briefApplicant(r.applicant), placement: r.placement?.ok ? 'מאושר לשיבוץ (אין מה שמעכב)' : r.placement?.blockers?.length ? `מעכב את האישור לשיבוץ: ${r.placement.blockers.join(', ')}` : undefined,
    student: r.student ?? undefined, suggestion: r.suggestion ?? undefined, files: r.files?.length ? r.files.map(f => ({ id: f.id, kind: f.kind, filename: f.filename, mime: f.mime })) : undefined, forms: [],
    history: (r.events ?? []).slice(0, history).map(e => ({ at: e.at, kind: e.kind, by: e.actor === 'staff' ? e.userId ?? 'staff' : e.actor, ...(e.data && Object.keys(e.data).length ? { data: e.data } : {}) })) };
  let hidden = false;
  for (const sub of (r.submissions ?? []).filter(x => !x.status || x.status === 'submitted').slice(0, 6)) {
    try {
      const f = await h.call('GET /api/admissions/submission', { query: { id: sub.id } });
      if ((f.answers ?? []).some(x => (x.sensitive || x.hidden) && !x.empty) && !open) hidden = true;
      out.forms.push({ submissionId: sub.id, title: f.form?.title ?? sub.formTitle, kind: sub.kind, submittedAt: day(sub.submittedAt), by: sub.by ?? undefined, answers: briefAnswers(f.answers, open) });
    } catch (error) { out.forms.push({ submissionId: sub.id, title: sub.formTitle, kind: sub.kind, error: cut(error.message, 120) }); }
  }
  if (hidden) out.note = SENSITIVE_NOTE;
  try {
    const c = await h.call('GET /api/admissions/flow/card', { query: { id } });
    out.grading = c.grade ? { grade: c.grade.grade ?? undefined, note: c.grade.note ?? undefined, hint: c.grade.hint ?? undefined, ready: c.grade.ready } : undefined;
    if (c.assembly) out.assembly = { arrivedAt: day(c.assembly.arrivedAt), assemblyAt: day(c.assembly.assemblyAt), assemblyPhone: c.assembly.assemblyPhone ?? undefined, phoneDiffers: c.assembly.phoneDiffers || undefined, introForm: c.assembly.intro ? { fileId: c.assembly.intro.id, filename: c.assembly.intro.filename } : undefined, blockers: c.assembly.blockers?.length ? c.assembly.blockers : undefined };
    if (c.handover) out.handover = { studentId: c.handover.studentId ?? undefined, mode: c.handover.mode, blocked: c.handover.blocked ?? undefined };
  } catch { /* החלק הזה אינו חובה */ }
  try {
    const t = await h.call('GET /api/admissions/thread', { query: { id } });
    const items = t.items ?? t.thread ?? [];
    out.thread = { waitingSince: t.waitingSince ?? undefined, messages: items.slice(-messages).map(m => ({ at: m.at, direction: m.direction, channel: m.channel, who: m.who, by: m.by ?? undefined, subject: m.subject ?? undefined, text: cut(m.body, 1500), status: m.status !== 'sent' && m.status !== 'received' ? m.status : undefined })) };
  } catch (error) { out.thread = { error: cut(error.message, 120) }; }
  return out;
}
/** השינויים שבקלט של admission_update, כל אחד כנתיב אחד: [{ what, route, body, title, fields, text?, editable? }] */
function changesOf(a, id) {
  const out = [];
  const has = k => a[k] !== undefined;
  if (has('grade')) {
    if (a.grade !== null && !GRADES.includes(a.grade)) throw fail(400, `דרגה לא מוכרת. הדרגות: ${GRADES.join(' ')}`);
    out.push({ what: 'grade', route: 'POST /api/admissions/grade', body: { id, grade: a.grade, ...(a.gradeNote != null ? { note: String(a.gradeNote) } : {}) }, title: a.grade ? 'קביעת דרגה' : 'מחיקת הדרגה', fields: [['דרגה', a.grade ?? 'בלי דרגה'], ...(a.gradeNote ? [['הערה', String(a.gradeNote)]] : [])] });
  }
  if (has('decision')) {
    if (a.decision !== null && !DECISION_KEYS.includes(a.decision)) throw fail(400, `החלטה לא מוכרת. ${DECISION_HELP}`);
    out.push({ what: 'decision', route: 'POST /api/admissions/decision', body: { ids: [id], decision: a.decision, note: a.decisionNote ? String(a.decisionNote) : '' }, title: 'החלטה על מועמד', fields: [['החלטה', a.decision ? decisionLabel(a.decision) : 'ביטול ההחלטה'], ...(a.decisionNote ? [['הערה', String(a.decisionNote)]] : [])] });
  }
  if (has('condition')) {
    const c = a.condition ?? {};
    if (!CONDITION_KINDS.some(k => k.key === c.kind)) throw fail(400, 'סוג התנאי לא מוכר (terms, deposit או other)');
    // אותם שדות כמו במסך; הבדיקה (סכום, מטבע, מי חותם, אורך הנוסח) היא של הנתיב
    const condition = { kind: c.kind, text: c.text ? String(c.text) : undefined, blocks: c.blocks === 'none' ? 'none' : 'placement', note: c.note ? String(c.note) : undefined, ...pick(c, ['amount', 'currency', 'signer', 'terms', 'signable']) };
    out.push({ what: 'condition', route: 'POST /api/admissions/condition', body: { ids: [id], condition },
      title: 'הוספת תנאי קבלה', fields: conditionFields({ ...condition, text: condition.text ?? CONDITION_KINDS.find(k => k.key === c.kind).label, blocks: condition.blocks }) });
  }
  if (has('request')) {
    const r = a.request ?? {};
    const text = String(r.text ?? '').trim();
    const items = Array.isArray(r.items) ? r.items.map(String) : [];
    if (!text && !items.length) throw fail(400, 'בבקשת השלמה צריך לכתוב מה מבקשים, או לבחור שאלות');
    out.push({ what: 'request', route: 'POST /api/admissions/request', body: { ids: [id], text, items }, title: 'בקשת השלמה מהמועמד', fields: items.length ? [['שאלות להשלמה', String(items.length)]] : [], text, editable: !!text });
  }
  if (has('track')) {
    if (a.track !== null && !TRACK_KEYS.includes(a.track)) throw fail(400, `מסלול לא מוכר. ${TRACK_HELP}`);
    out.push({ what: 'track', route: 'POST /api/admissions/office/track', body: { id, track: a.track }, title: 'מסלול הלינה והתשלום', fields: [['מסלול', a.track ? trackLabel(a.track) : 'לא ידוע']] });
  }
  if (has('assignTo')) out.push({ what: 'assign', route: 'POST /api/admissions/assign', body: { ids: [id], userId: a.assignTo || null }, title: 'אחראי על התיק', fields: [['אחראי', a.assignTo || 'בלי אחראי']] });
  if (has('addTags') || has('removeTags')) {
    const add = (a.addTags ?? []).map(String), remove = (a.removeTags ?? []).map(String);
    if (add.length || remove.length) out.push({ what: 'tags', route: 'POST /api/admissions/tags', body: { ids: [id], add, remove }, title: 'תגיות', fields: [...(add.length ? [['להוסיף', add.join(', ')]] : []), ...(remove.length ? [['להסיר', remove.join(', ')]] : [])] });
  }
  if (has('note')) {
    const text = String(a.note ?? '').trim();
    if (!text) throw fail(400, 'ההערה ריקה');
    out.push({ what: 'note', route: 'POST /api/admissions/note', body: { ids: [id], text }, title: 'הערה בתיק המועמד', fields: [], text, editable: true });
  }
  return out;
}
/** בקשת שליחה בצורה שהנתיב של התכתובת מצפה לה */
function messageBody(a) {
  const ids = (Array.isArray(a.ids) ? a.ids : []).map(String).filter(Boolean);
  if (!ids.length) throw fail(400, 'צריך לבחור מועמדים (ids)');
  const text = a.text != null ? String(a.text).trim() : '';
  if (!text && !a.templateId) throw fail(400, 'צריך נוסח (text) או תבנית (templateId)');
  if (a.channel != null && !CHANNELS.includes(a.channel)) throw fail(400, 'ערוץ לא מוכר (auto, email, sms או whatsapp)');
  if (a.to != null && !AUDIENCES.includes(a.to)) throw fail(400, 'נמען לא מוכר (reach, student, parents, all או verified)');
  return { ids, channel: a.channel ?? 'auto', to: a.to ?? 'reach', ...(a.templateId ? { templateId: String(a.templateId) } : {}), ...(a.subject ? { subject: String(a.subject) } : {}), ...(text ? { body: text } : {}) };
}
const SINGLE_MAX = 5;

// ===== הרצה של פעולה מהטבלה =====
/** כתיבה: הנתיב (או הצעדים) והגוף, אחרי בדיקת הקלט */
async function buildOf(e, a, h) {
  const missing = (e.input.required ?? []).filter(k => a[k] == null || a[k] === '' || (Array.isArray(a[k]) && !a[k].length));
  if (missing.length) throw fail(400, `חסרים שדות חובה: ${missing.join(', ')}`);
  if (e.build) return e.build(a, h);
  return { route: e.routes[0], body: await e.body(a, h) };
}
async function runWrite(e, a, h) {
  const b = await buildOf(e, a, h);
  if (b.steps) {
    const results = [];
    for (const step of b.steps) {
      try { results.push({ ...step.body, ok: true, ...(await h.call(step.route, { body: step.body })) }); }
      catch (error) { if (b.steps.length === 1 || !error.status || error.status >= 500) throw error; results.push({ ...step.body, ok: false, error: error.message }); }
    }
    return { done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).map(r => pick(r, ['fileId', 'applicantId', 'error'])), results: results.map(r => pick(r, ['fileId', 'applicantId', 'ok', 'error'])) };
  }
  const r = await h.call(b.route, { body: b.body });
  return e.out ? e.out(r, a) : r;
}

/** כרטיס האישור של פעולת כתיבה (גם לעוזר וגם לכרטיס שנפתח במערכת מחיבור MCP) */
async function cardFor(e, a, h) {
  const card = { ...(e.card ? await e.card(a, h) : await defaultCard(e, a, h)) };
  card.title ??= e.title; card.icon ??= e.icon ?? 'check'; card.confirm ??= 'מאשר ומבצע';
  if (e.done) card.doneText = e.done;
  if (e.alwaysConfirm) card.alwaysConfirm = true;
  return card;
}
/** ב־MCP, פעולה שלא מבוצעת מהחיבור (mcpPending): כרטיס אישור ממתין במערכת, ורק לחיצה על "מאשר" שם מבצעת */
async function pendingCard(e, a, h, api) {
  if (typeof api.pending !== 'function') throw fail(503, 'כרטיסי אישור אינם זמינים בחיבור הזה');
  const b = await buildOf(e, a, h);
  const card = await cardFor(e, a, h);
  const r = await api.pending(`admission_${e.key}`, { route: b.route, body: b.body }, card);
  return { pending: true, actionId: r.actionId, done: false,
    message: 'נוצר כרטיס אישור; מנהל צריך ללחוץ "מאשר" במערכת. שום דבר לא נשלח למשרד עד אז.',
    where: `במערכת הרישום: עוזר ה־AI ← השיחה "${r.title}"`, link: `${h.origin}/?ai=1&aiconv=${encodeURIComponent(r.conversationId)}`, students: card.to };
}
/** הכלי של MCP לרשומה מהטבלה */
function mcpTool(e, db) {
  return { name: e.name, title: e.title, description: e.description, perm: e.perm, routes: e.routes,
    ...(e.kind === 'write' ? { write: true, ...(e.destructive ? { destructive: true } : {}), ...(e.idempotent ? { idempotent: true } : {}), ...(e.alwaysConfirm ? { alwaysConfirm: true } : {}) } : {}),
    ...(e.openWorld ? { openWorld: true } : {}), input: e.input,
    run: (a, api) => {
      const h = { me: api.me, origin: api.origin ?? '', mode: 'mcp', db, call: api.call };
      if (e.mcpPending) return pendingCard(e, a, h, api);
      return e.kind === 'write' ? runWrite(e, a, h) : e.run(a, h);
    } };
}

/** הכלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs: perm (מחרוזת, או רשימה שאחת ממנה מספיקה), write, destructive, idempotent, openWorld. */
export function admissionMcpTools({ db = null } = {}) {
  const hOf = api => ({ me: api.me, origin: api.origin ?? '', mode: 'mcp', db, call: api.call });
  return [
    { name: 'admissions_list', title: 'מועמדים לקבלה', description: `רשימת המועמדים החדשים של המחזור: שם, מספר פנייה, ישיבה, שלב, דרגה, החלטה, מסלול, מה חסר בתיק, וממתי ממתין לתשובה. סינון: stage (${STAGE_HELP}), queue = תור חריגים (${QUEUE_HELP}), search = שם, טלפון, מייל, מספר פנייה או ישיבה. מחזיר גם כמה מועמדים בכל שלב ובכל תור.`,
      perm: P.view, routes: ['GET /api/admissions/list'],
      input: obj({ season: SEASON, stage: en('שלב', STAGE_KEYS), queue: s('תור חריגים'), search: s('חיפוש חופשי'), grade: s(`דרגה: ${GRADES.join(' ')}, או none`), track: s(`מסלול: ${TRACK_HELP}, או unset`), decision: s(`החלטה: ${DECISION_HELP}, או none`),
        missing: s(`מה חסר: ${MISSING.map(m => m.key).join(', ')}`), assigned: s('אחראי: me או מזהה משתמש'), tag: s('תגית'), yeshiva: s('ישיבה'), sort: s('מיון'), limit: int('כמה להחזיר (ברירת מחדל 60)', 1, 200), page: int('עמוד', 1, 100) }),
      run: async (a, api) => {
        const r = await api.call('GET /api/admissions/list', { query: { season: a.season, stage: a.stage, queue: a.queue, q: a.search, grade: a.grade, track: a.track, decision: a.decision, missing: a.missing, assigned: a.assigned, tag: a.tag, yeshiva: a.yeshiva, sort: a.sort, page: a.page } });
        return { season: r.season, total: r.total, applicants: (r.rows ?? []).slice(0, a.limit ?? 60).map(briefRow), byStage: Object.fromEntries(Object.entries(r.counts?.byStage ?? {}).map(([k, n]) => [stageLabel(k), n])), queues: r.counts?.queues };
      } },
    { name: 'admission_get', title: 'תיק מועמד', description: `תיק של מועמד אחד לפי id (מ־admissions_list): פרטים מזהים, שלב, דרגה והצעת הדרגה, החלטה, מה חסר, תנאים, בקשות השלמה, אסיפת ההיכרות, הטפסים שמילא וההמלצה (שאלה ותשובה), הקבצים, ההיסטוריה והתכתובת. ${SENSITIVE_NOTE}`,
      perm: P.any, routes: ['GET /api/admissions/applicant', 'GET /api/admissions/submission', 'GET /api/admissions/thread', 'GET /api/admissions/flow/card'],
      input: obj({ id: ID }, ['id']), run: (a, api) => getCard(hOf(api), String(a.id)) },
    { name: 'admissions_stats', title: 'סיכומי הקבלה', description: 'סיכום המחזור: כמה מועמדים בכל שלב ובכל דרגה, המשפך (מילאו שאלון, יש המלצה, דורגו, התקבלו, הגיעו, השתתפו באסיפה, מאושרים לשיבוץ), פילוח לפי ישיבות, והמתנה ממוצעת לתשובה.',
      perm: P.view, routes: ['GET /api/admissions/stats'], input: obj({ season: SEASON }), run: (a, api) => api.call('GET /api/admissions/stats', { query: { season: a.season } }) },
    { name: 'admission_office_record', title: 'הרישום של מועמד במשרד הגשמי', description: 'מה שנקרא מהמשרד הגשמי על מועמד (id מ־admissions_list): השם כפי שנרשם שם (גם באנגלית), פרטי קשר, המצב אצלם (נרשם / Accepted / בהמתנה…), האם יש תמונה, והשדות ששונים ממה שרשום אצלנו.',
      perm: P.view, routes: ['GET /api/admissions/office/record'], input: obj({ id: ID }, ['id']),
      run: async (a, api) => {
        const r = await api.call('GET /api/admissions/office/record', { query: { applicant: a.id } });
        return { applicant: { id: r.applicant.id, name: r.applicant.name, decision: r.applicant.decision ? decisionLabel(r.applicant.decision) : undefined, track: r.applicant.track ? trackLabel(r.applicant.track) : undefined,
          markedAtOfficeAt: day(r.applicant.officeAcceptedAt), reportedToUnionAt: day(r.applicant.unionReportedAt) }, records: (r.records ?? []).map(briefRecord), note: r.records?.length ? undefined : 'לא נמצא רישום שלו במשרד הגשמי' };
      } },
    { name: 'admission_office_photo', title: 'התמונה של מועמד מהמשרד הגשמי', description: 'התמונה שהמועמד העלה ברישום במשרד הגשמי (id = מזהה המועמד). מוחזרת כתמונה. אם במשרד הועלה קובץ שאינו תמונה, או שאין תמונה, מוחזר הסבר.',
      perm: P.manage, routes: ['GET /api/admissions/office/photo-data'], input: obj({ id: ID, recordId: s('מזהה הרשומה במשרד (אם יש כמה)') }, ['id']),
      run: async (a, api) => {
        const r = await api.call('GET /api/admissions/office/photo-data', { query: { applicant: a.id, id: a.recordId } });
        const meta = { recordId: r.recordId, applicantId: r.applicantId ?? undefined, name: r.name, mime: r.mime, size: r.size };
        if (!r.image) return { ...meta, image: false, note: r.note };
        return { ...meta, image: true, mcpContent: [{ type: 'image', data: r.base64, mimeType: r.mime }, { type: 'text', text: `התמונה של ${r.name} מהמשרד הגשמי` }] };
      } },
    { name: 'admissions_office_status', title: 'מצב החיבור למשרד הגשמי', description: 'האם הקריאה מהמשרד הגשמי עובדת, מתי סונכרן לאחרונה ומה נמצא, וכמה רשומות בכל מצב (כולל כמה התקבלו אצלנו ועדיין לא סומנו במשרד). עם list: רשימת שמות של אחת מרשימות החריגים (ahead = מסומנים במשרד ואצלנו עוד לא הוחלט · no-questionnaire = נרשמו במשרד ולא מילאו שאלון · unlinked = רשומות במשרד בלי מועמד · not-registered = התקבלו אצלנו ולא נרשמו במשרד).',
      perm: P.manage, routes: ['GET /api/admissions/office/status', 'GET /api/admissions/office/records'], input: obj({ season: SEASON, list: en('רשימת חריגים להצגה', ['ahead', 'no-questionnaire', 'unlinked', 'not-registered']) }),
      run: async (a, api) => {
        const out = briefStatus(await api.call('GET /api/admissions/office/status', { query: { season: a.season } }));
        if (!a.list) return out;
        const r = await api.call('GET /api/admissions/office/records', { query: { season: a.season } });
        const flag = { ahead: 'ahead', 'no-questionnaire': 'noQuestionnaire', unlinked: 'unlinked' }[a.list];
        return { ...out, list: a.list, rows: flag ? (r.rows ?? []).filter(x => x.flags?.[flag]).slice(0, 200).map(briefRecordRow) : (r.notRegistered ?? []).slice(0, 200).map(x => ({ id: x.id, name: x.name, decision: decisionLabel(x.decision) })) };
      } },
    { name: 'admissions_union_list', title: 'רשימת האיגוד', description: 'המועמדים שהתקבלו במסלול של איגוד תלמידי הקבוצה: שם, ישיבה, טלפון, מתי התקבל, האם מאושר לשיבוץ, והאם כבר דווח לאיגוד. filter: new = מה שחדש מאז הדיווח האחרון (ברירת מחדל) · approved = המאושרים לשיבוץ · all. האיגוד משבץ רק את מי שמאושר לשיבוץ.',
      perm: P.manage, routes: ['GET /api/admissions/union/list'], input: obj({ season: SEASON, filter: en('סינון', ['new', 'approved', 'all']) }),
      run: async (a, api) => {
        const r = await api.call('GET /api/admissions/union/list', { query: { season: a.season, filter: a.filter ?? 'new' } });
        return { students: (r.rows ?? []).slice(0, 300).map(briefUnion), leftTheList: (r.removed ?? []).map(briefUnion), counts: r.counts, lastReport: r.lastReport ?? undefined };
      } },
    { name: 'admission_templates_list', title: 'תבניות ההודעות למועמדים', description: 'התבניות של הודעות למועמדים (התקבל, חסרה המלצה, ביקשנו השלמה…): מזהה, שם, שלב, לאילו ערוצים מתאימה, הנושא והנוסח, והשדות שאפשר לשלב בנוסח (שם, מספר פנייה, מה חסר, קישור לאזור האישי).',
      perm: P.view, routes: ['GET /api/admissions/templates'], input: obj({ all: bool('גם תבניות שאינן פעילות') }),
      run: async (a, api) => { const r = await api.call('GET /api/admissions/templates'); return { templates: (r.templates ?? []).filter(t => a.all || t.active !== false).map(t => briefTemplate(t)), fields: r.fields, triggers: r.triggers }; } },
    { name: 'admission_message_preview', title: 'תצוגה מקדימה של הודעה למועמדים', description: 'לפני שליחה: לכל מועמד לאן ההודעה תלך (ערוץ וכתובת), הנוסח אחרי מילוי השדות, ומי ידולג ולמה. לא שולח ולא רושם דבר. ids: המועמדים; text או templateId; channel: auto / email / sms / whatsapp; to: reach (התלמיד, ואם אין: ההורים) / student / parents / all / verified.',
      perm: P.manage, routes: ['POST /api/admissions/message/preview'], input: obj({ ids: IDS, text: s('הנוסח'), templateId: s('מזהה תבנית (מ־admission_templates_list)'), subject: s('נושא (במייל)'), channel: en('ערוץ', CHANNELS), to: en('אל מי', AUDIENCES) }, ['ids']),
      run: async (a, api) => { const r = await api.call('POST /api/admissions/message/preview', { body: messageBody(a) }); return { canSend: r.canSend, problems: r.problems?.length ? r.problems : undefined, counts: r.counts, rows: (r.rows ?? []).slice(0, 100).map(briefPreview) }; } },
    { name: 'admission_update', title: 'עדכון תיק מועמד', description: `עדכון של מועמד אחד, כמו במסך (שולחים רק מה שמשתנה): grade (${GRADES.join(' ')}, או null למחיקה) עם gradeNote · decision (${DECISION_HELP}, או null) עם decisionNote · condition = תנאי קבלה חדש (משכון: amount + currency ILS / USD; לחתימה באתר: terms = הנוסח המלא עד 6000 תווים, signer = parent / student, ובתנאי other גם signable) · request = בקשת השלמה שהמועמד רואה באתר · track (${TRACK_HELP}) · assignTo = מזהה האחראי · addTags / removeTags · note = הערה בהיסטוריה של התיק. כל שינוי נרשם בתיק על שם המשתמש.`,
      perm: P.manage, write: true, routes: ['POST /api/admissions/grade', 'POST /api/admissions/decision', 'POST /api/admissions/condition', 'POST /api/admissions/request', 'POST /api/admissions/office/track', 'POST /api/admissions/assign', 'POST /api/admissions/tags', 'POST /api/admissions/note'],
      input: obj({ id: ID, grade: { type: ['string', 'null'], description: 'הדרגה' }, gradeNote: s('הערה לדרגה'), decision: { type: ['string', 'null'], description: 'ההחלטה' }, decisionNote: s('הערה להחלטה'), condition: NEW_CONDITION, request: REQUEST,
        track: { type: ['string', 'null'], description: 'המסלול' }, assignTo: { type: ['string', 'null'], description: 'מזהה המשתמש האחראי (null = בלי אחראי)' }, addTags: arr('תגיות להוספה'), removeTags: arr('תגיות להסרה'), note: s('הערה בתיק') }, ['id']),
      run: async (a, api) => {
        const changes = changesOf(a, String(a.id));
        if (!changes.length) throw fail(400, 'לא נשלח שום שינוי');
        const done = [], failed = [];
        for (const c of changes) {
          try {
            const r = await api.call(c.route, { body: c.body });
            const bad = r?.results?.find(x => x.ok === false);
            if (bad) failed.push({ what: c.what, error: bad.error }); else done.push(c.what);
          } catch (error) { if (changes.length === 1 || !error.status || error.status >= 500) throw error; failed.push({ what: c.what, error: error.message }); }
        }
        return { id: a.id, done, failed };
      } },
    { name: 'admission_message_send', title: 'שליחת הודעה למועמד', description: `שליחת הודעה (מייל, סמס או וואטסאפ) למועמד אחד או לכמה (עד ${SINGLE_MAX}), בנוסח חופשי או לפי תבנית, ורישום שלה בתכתובת שלו. ההודעה נשלחת מיד: כדאי לבדוק קודם עם admission_message_preview. לרבים: admissions_message_send_bulk. ids; text או templateId; channel: auto (הערוץ הטוב ביותר) / email / sms / whatsapp; to: reach / student / parents / all / verified.`,
      perm: P.manage, write: true, openWorld: true, routes: ['POST /api/admissions/message/send'],
      input: obj({ ids: idsOf(`מזהי המועמדים (עד ${SINGLE_MAX})`), text: s('הנוסח'), templateId: s('מזהה תבנית'), subject: s('נושא (במייל)'), channel: en('ערוץ', CHANNELS), to: en('אל מי', AUDIENCES), idempotencyKey: s('מזהה ייחודי (UUID) לשליחה הזו, כדי שלא תישלח פעמיים') }, ['ids']),
      run: (a, api) => {
        const body = messageBody(a);
        if (body.ids.length > SINGLE_MAX) throw fail(400, `לשליחה ליותר מ־${SINGLE_MAX} מועמדים משתמשים ב־admissions_message_send_bulk`);
        return api.call('POST /api/admissions/message/send', { body: { ...body, batchId: a.idempotencyKey ?? randomUUID() } });
      } },
    ...ACTIONS.map(e => mcpTool(e, db)),
  ];
}

/** כל הנתיבים שהכלים קוראים להם, לבדיקה שלכל פעולה במסכים יש כלי (test/round12-adm-ai.test.mjs) */
export function admissionCoverage() {
  const mcp = new Set(admissionMcpTools().flatMap(t => t.routes ?? []));
  const ai = new Set([...AI_DEDICATED_ROUTES, ...ACTIONS.filter(e => e.ai !== false).flatMap(e => e.routes)]);
  return { mcp, ai };
}
/** נתיבים שאין להם כלי משלהם, ולמה */
export const ADMISSION_ROUTES_EXCLUDED = {
  'GET /api/admissions/office/photo': 'קובץ גולמי: אותה תמונה עוברת כתמונה ב־admission_office_photo (photo-data)',
  'POST /api/admissions/live/create': 'התשובה היא העותק היחיד של קישור סודי: דרך AI הוא היה נשאר בהיסטוריה של השיחה. נוצר רק במסך (המלצת adm-live)',
  'GET /api/admissions/live': 'הדף הציבורי של הרשימה החיה (לפי מפתח בקישור), לא פעולה של הצוות',
};
const AI_DEDICATED_ROUTES = ['GET /api/admissions/list', 'GET /api/admissions/applicant', 'GET /api/admissions/submission', 'GET /api/admissions/thread', 'GET /api/admissions/flow/card', 'GET /api/admissions/stats',
  'GET /api/admissions/office/status', 'GET /api/admissions/office/record', 'GET /api/admissions/office/photo-data', 'GET /api/admissions/union/list', 'GET /api/admissions/templates', 'POST /api/admissions/message/preview',
  'POST /api/admissions/grade', 'POST /api/admissions/decision', 'POST /api/admissions/condition', 'POST /api/admissions/request', 'POST /api/admissions/office/track', 'POST /api/admissions/assign', 'POST /api/admissions/tags', 'POST /api/admissions/note',
  'POST /api/admissions/message/send', 'GET /api/admissions/assembly/list', 'GET /api/admissions/assembly/scan', 'POST /api/admissions/assembly/assign'];

/** שורה בקטלוג של העוזר: "key: מה עושה [param*, param=a|b]" */
function catalogLine(e) {
  const req = new Set(e.input.required ?? []);
  const params = Object.entries(e.input.properties ?? {}).map(([k, p]) => `${k}${req.has(k) ? '*' : ''}${p.enum && p.enum.filter(v => v !== null).length <= 6 ? `=${p.enum.filter(v => v !== null).join('|')}` : ''}`).join(', ');
  return `${e.key}: ${e.about}${params ? ` [${params}]` : ''}${e.alwaysConfirm ? ' (תמיד באישור)' : ''}`;
}

/**
 * הכלים לעוזר הפנימי (toolset ב־src/ai.mjs): קריאה ישירה דרך הנתיבים של המודול, ושינויים דרך propose (כרטיס אישור, או ביצוע מיד לפי ההגדרות).
 * @param {{ db?: any, me: any, propose: Function | null, routes: Record<string, Function> | null }} deps routes: כל נתיבי השרת
 */
export function admissionAiTools({ db = null, me, propose = null, routes = null }) {
  if (!routes || !admCan(me, 'any')) return [];
  const view = admCan(me, 'view');
  const manage = admCan(me, 'manage');
  const call = async (key, { query = {}, body = {}, raw = false } = {}) => {
    const route = routes[key];
    if (!route) throw new Error('הפעולה הזו עוד לא זמינה במערכת');
    const [, path] = key.split(' ');
    const url = new URL(`http://local${path}`);
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    const out = await route({ me, url, body, req: { method: key.split(' ')[0], headers: {} }, res: null, ip: 'ai' });
    if (out?.handled || (out?.raw && !raw)) throw fail(400, 'הפעולה הזו לא זמינה דרך העוזר');
    return out;
  };
  const h = { me, call, origin: '', mode: 'ai', db };
  const nameOf = async id => (await namesOf(h, [id])) ?? 'מועמד';
  const mine = ACTIONS.filter(e => e.ai !== false && toolAllowed(me, e.perm));
  const reads = mine.filter(e => e.kind === 'read' || e.aiDirect);
  const writes = mine.filter(e => e.kind === 'write' && !e.aiDirect);
  const byKey = new Map(mine.map(e => [e.key, e]));
  const proposeAction = async (e, a) => {
    const b = await buildOf(e, a, h);
    return propose(`admission_${e.key}`, b.steps ? { steps: b.steps } : { route: b.route, body: b.body }, await cardFor(e, a, h));
  };

  const tools = [];
  if (view) tools.push({
    name: 'list_admissions', label: input => (input.search ? `מחפש מועמד: "${cut(input.search, 40)}"` : 'בודק את רשימת המועמדים'),
    description: `המועמדים החדשים (קבלת תלמידים): שם, מספר פנייה, ישיבה, שלב, דרגה, החלטה, מסלול, מה חסר, וממתי ממתין לתשובה שלנו. stage: ${STAGE_HELP}. queue: ${QUEUE_HELP}. search: שם, טלפון, מייל, מספר פנייה או ישיבה. השתמש בו כדי למצוא את מזהה המועמד (id).`,
    input_schema: { type: 'object', properties: { stage: { type: 'string', enum: STAGE_KEYS }, queue: { type: 'string' }, search: { type: 'string' }, season: { type: 'string' }, grade: { type: 'string' }, decision: { type: 'string' }, track: { type: 'string' }, limit: { type: 'integer' } } },
    run: async input => {
      const r = await call('GET /api/admissions/list', { query: { season: input.season, stage: input.stage, queue: input.queue, q: input.search, grade: input.grade, decision: input.decision, track: input.track } });
      return { total: r.total, applicants: (r.rows ?? []).slice(0, Math.min(100, Math.max(1, Number(input.limit) || 40))).map(briefRow), byStage: Object.fromEntries(Object.entries(r.counts?.byStage ?? {}).map(([k, n]) => [stageLabel(k), n])), queues: r.counts?.queues };
    },
  });
  tools.push({
    name: 'get_admission', label: async input => `קורא את תיק הקבלה של ${await nameOf(String(input.applicant_id))}`,
    description: `תיק של מועמד אחד לפי applicant_id (מ־list_admissions): פרטים, שלב, דרגה והצעת הדרגה, החלטה, מה חסר, תנאים, בקשות השלמה, אסיפת ההיכרות, הטפסים שמילא וההמלצה, הקבצים, היסטוריה ותכתובת. ${SENSITIVE_NOTE}`,
    input_schema: { type: 'object', properties: { applicant_id: { type: 'string' } }, required: ['applicant_id'] },
    run: input => getCard(h, String(input.applicant_id), { history: 20, messages: 20 }),
  });
  if (view) tools.push({
    name: 'admission_stats', label: () => 'מסכם את מצב הקבלה',
    description: 'סיכום המחזור: כמה מועמדים בכל שלב ובכל דרגה, המשפך עד "מאושר לשיבוץ", פילוח לפי ישיבות, והמתנה ממוצעת לתשובה.',
    input_schema: { type: 'object', properties: { season: { type: 'string' } } },
    run: input => call('GET /api/admissions/stats', { query: { season: input.season } }),
  }, {
    name: 'admission_office', label: async input => (input.applicant_id ? `בודק את הרישום של ${await nameOf(String(input.applicant_id))} במשרד הגשמי` : 'בודק את החיבור למשרד הגשמי'),
    description: 'עם applicant_id: מה שנקרא מהמשרד הגשמי על המועמד (שם, פרטי קשר, המצב אצלם, האם יש תמונה, ומה שונה מהרשום אצלנו). בלי applicant_id (למנהל): מצב החיבור, הסנכרון האחרון והמספרים.',
    input_schema: { type: 'object', properties: { applicant_id: { type: 'string' } } },
    run: async input => {
      if (!input.applicant_id) return briefStatus(await call('GET /api/admissions/office/status'));
      const r = await call('GET /api/admissions/office/record', { query: { applicant: String(input.applicant_id) } });
      return { applicant: r.applicant?.name, markedAtOfficeAt: day(r.applicant?.officeAcceptedAt), records: (r.records ?? []).map(briefRecord), note: r.records?.length ? undefined : 'לא נמצא רישום שלו במשרד הגשמי' };
    },
  }, {
    name: 'admission_scan_image', label: input => `קורא ${Array.isArray(input.ids) && input.ids.length > 1 ? `${input.ids.length} טופסי היכרות סרוקים` : 'טופס היכרות סרוק'}`,
    description: `טופס היכרות סרוק כתמונה שאתה רואה וקורא (file_id, או file_ids עד 6). PDF מוחזר כמסמך. ${SCAN_HOWTO}`,
    input_schema: { type: 'object', properties: { file_id: { type: 'string' }, file_ids: { type: 'array', items: { type: 'string' } } } },
    run: input => scanImages({ id: input.file_id, ids: input.file_ids }, h),
  });
  if (manage) tools.push({
    name: 'admission_office_photo', label: async input => `מביא את התמונה של ${await nameOf(String(input.applicant_id))} מהמשרד הגשמי`,
    description: 'התמונה שהמועמד העלה ברישום במשרד הגשמי, לפי applicant_id. מוחזרת כתמונה שאפשר לראות.',
    input_schema: { type: 'object', properties: { applicant_id: { type: 'string' } }, required: ['applicant_id'] },
    run: async input => {
      const r = await call('GET /api/admissions/office/photo-data', { query: { applicant: String(input.applicant_id) } });
      const head = { type: 'text', text: `התמונה של ${r.name} מהמשרד הגשמי${r.image ? '' : `: ${r.note}`}` };
      return { blocks: r.image ? [head, { type: 'image', source: { type: 'base64', media_type: r.mime, data: r.base64 } }] : [head] };
    },
  }, {
    name: 'admission_union_list', label: () => 'בודק את רשימת האיגוד',
    description: 'המועמדים שהתקבלו במסלול של איגוד תלמידי הקבוצה: מי חדש מאז הדיווח האחרון (filter: new), מי מאושר לשיבוץ (approved), או כולם (all).',
    input_schema: { type: 'object', properties: { filter: { type: 'string', enum: ['new', 'approved', 'all'] } } },
    run: async input => { const r = await call('GET /api/admissions/union/list', { query: { filter: input.filter ?? 'new' } }); return { students: (r.rows ?? []).slice(0, 150).map(briefUnion), leftTheList: (r.removed ?? []).map(briefUnion), counts: r.counts, lastReport: r.lastReport ?? undefined }; },
  }, {
    name: 'admission_message_preview', label: () => 'בודק לאן ההודעה תישלח',
    description: 'התבניות של הודעות למועמדים (בלי applicant_ids), או תצוגה מקדימה של הודעה (עם applicant_ids, ועם text או template_id): לכל מועמד לאן תלך, הנוסח אחרי מילוי השדות, ומי ידולג ולמה. לא שולח דבר.',
    input_schema: { type: 'object', properties: { applicant_ids: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, template_id: { type: 'string' }, subject: { type: 'string' }, channel: { type: 'string', enum: CHANNELS }, to: { type: 'string', enum: AUDIENCES } } },
    run: async input => {
      if (!input.applicant_ids?.length) { const r = await call('GET /api/admissions/templates'); return { templates: (r.templates ?? []).filter(t => t.active !== false).map(t => briefTemplate(t, 600)) }; }
      const r = await call('POST /api/admissions/message/preview', { body: messageBody({ ids: input.applicant_ids, text: input.text, templateId: input.template_id, subject: input.subject, channel: input.channel, to: input.to }) });
      return { canSend: r.canSend, problems: r.problems?.length ? r.problems : undefined, counts: r.counts, rows: (r.rows ?? []).slice(0, 40).map(briefPreview) };
    },
  }, {
    name: 'admission_unassigned_scans', label: () => 'בודק את הסריקות שלא שויכו',
    description: `טופסי היכרות סרוקים שעוד לא שויכו (file_id, שם הקובץ, מתי הועלה), ומי השתתף באסיפת ההיכרות ואין לו טופס (שם, מספר, כינוי, ישיבה). ${SCAN_HOWTO}`,
    input_schema: { type: 'object', properties: { season: { type: 'string' } } },
    run: input => unassignedScans({ season: input.season }, h),
  });
  if (reads.length) tools.push({
    name: 'admission_read', label: input => `בודק בקבלת התלמידים: ${byKey.get(input.what)?.title ?? input.what ?? ''}`.slice(0, 90),
    description: `קריאה בקבלת התלמידים (כל מה שאפשר לראות במסכי הקבלה). what = אחת מהפעולות, params = הקלט שלה (* = חובה). לפרטים מלאים על פעולה: admission_action_help.\n${reads.map(catalogLine).join('\n')}`,
    input_schema: { type: 'object', properties: { what: { type: 'string', enum: reads.map(e => e.key) }, params: { type: 'object' } }, required: ['what'] },
    run: async input => {
      const e = byKey.get(input.what);
      if (!e || !reads.includes(e)) throw new Error('פעולת קריאה לא מוכרת');
      const a = input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {};
      if (e.aiDirect) return runWrite(e, a, h);
      const missing = (e.input.required ?? []).filter(k => a[k] == null || a[k] === '');
      if (missing.length) throw new Error(`חסרים שדות חובה: ${missing.join(', ')}`);
      return e.run(a, h);
    },
  });
  if (!propose || !manage && !writes.length) { tools.push(helpTool(mine)); return tools; }
  if (manage) tools.push({
    name: 'propose_admission_update', label: async input => `מכין עדכון לתיק של ${await nameOf(String(input.applicant_id))}`,
    description: `שינוי בתיק של מועמד אחד (כרטיס לכל שינוי; לפי ההגדרות: ממתין לאישור המשתמש או מתבצע מיד). grade: ${GRADES.join(' ')} · decision: ${DECISION_HELP} · condition: { kind: terms / deposit / other, text, blocks: placement / none, amount + currency (ILS / USD) למשכון, signer (parent / student), terms = הנוסח המלא לחתימה באתר, signable ב־other } · request: { text, items } בקשת השלמה שהמועמד רואה באתר · track: ${TRACK_HELP} · assign_to: מזהה משתמש · add_tags / remove_tags · note: הערה בתיק.`,
    input_schema: { type: 'object', properties: { applicant_id: { type: 'string' }, grade: { type: ['string', 'null'] }, grade_note: { type: 'string' }, decision: { type: ['string', 'null'] }, decision_note: { type: 'string' },
      condition: { type: 'object' }, request: { type: 'object' }, track: { type: ['string', 'null'] }, assign_to: { type: ['string', 'null'] }, add_tags: { type: 'array', items: { type: 'string' } }, remove_tags: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } }, required: ['applicant_id'] },
    run: async input => {
      const id = String(input.applicant_id);
      const changes = changesOf({ grade: input.grade, gradeNote: input.grade_note, decision: input.decision, decisionNote: input.decision_note, condition: input.condition, request: input.request, track: input.track,
        assignTo: input.assign_to, addTags: input.add_tags, removeTags: input.remove_tags, note: input.note }, id);
      if (!changes.length) throw new Error('לא נשלח שום שינוי');
      const to = await nameOf(id);
      const results = [];
      for (const c of changes) {
        results.push(await propose('admission', { route: c.route, body: c.body }, { title: c.title, icon: c.what === 'note' || c.what === 'request' ? 'edit' : 'check', to, fields: c.fields, ...(c.text ? { text: c.text, editable: !!c.editable } : {}), confirm: 'מאשר ושומר' }));
      }
      if (results.every(r => r?.waiting_for_user)) return { waiting_for_user: true, cards: changes.length, note: 'כרטיס אישור הוצג למשתמש לכל שינוי. שום דבר לא נשמר עד שילחץ "מאשר". אל תכתוב שהשינוי בוצע.' };
      return { results };
    },
  }, {
    name: 'propose_admission_message', label: input => `מכין הודעה ל־${input.applicant_ids?.length === 1 ? 'מועמד' : `${input.applicant_ids?.length ?? 0} מועמדים`}`,
    description: 'שליחת הודעה למועמדים (מייל, סמס או וואטסאפ), בנוסח חופשי (text) או לפי תבנית (template_id). לפי ההגדרות: כרטיס שממתין לאישור המשתמש, או שליחה מיד. channel: auto / email / sms / whatsapp. to: reach (התלמיד, ואם אין: ההורים) / student / parents / all / verified.',
    input_schema: { type: 'object', properties: { applicant_ids: { type: 'array', items: { type: 'string' } }, text: { type: 'string' }, template_id: { type: 'string' }, subject: { type: 'string' }, channel: { type: 'string', enum: CHANNELS }, to: { type: 'string', enum: AUDIENCES } }, required: ['applicant_ids'] },
    run: async input => {
      const body = messageBody({ ids: input.applicant_ids, text: input.text, templateId: input.template_id, subject: input.subject, channel: input.channel, to: input.to });
      const p = await call('POST /api/admissions/message/preview', { body });
      if (p.problems?.length) throw new Error(p.problems[0]);
      const going = (p.rows ?? []).filter(r => r.deliveries?.length);
      if (!going.length) throw new Error((p.rows ?? [])[0]?.skipped ?? 'אין לאן לשלוח את ההודעה');
      const channels = [...new Set(going.flatMap(r => r.deliveries.map(d => CHANNEL_LABEL[d.channel] ?? d.channel)))].join(', ');
      const names = going.slice(0, 6).map(r => r.applicant?.name).filter(Boolean).join(', ') + (going.length > 6 ? ` ועוד ${going.length - 6}` : '');
      const skipped = (p.rows ?? []).length - going.length;
      return propose('admission_message', { route: 'POST /api/admissions/message/send', body: { ...body, batchId: randomUUID() } },
        // הנושא והנוסח מוצגים כפי שייראו אצל המועמד הראשון. הם אינם נערכים בכרטיס: עריכה שם הייתה שולחת לכולם את הנוסח של הראשון.
        { title: going.length === 1 ? 'הודעה למועמד' : `הודעה ל־${going.length} מועמדים`, icon: 'send', to: names, fields: [['ערוץ', channels], ...(going[0].subject ? [['נושא', going[0].subject]] : []), ...(skipped ? [['ידולגו', String(skipped)]] : []),
          ...(going.length > 1 ? [['הנוסח', 'מותאם לכל מועמד (מוצג הנוסח של הראשון)']] : [])], text: going[0].text, confirm: 'שלח', doneText: 'ההודעה נשלחה' });
    },
  }, {
    name: 'propose_admission_assign_scan', label: input => `מכין שיוך של ${Array.isArray(input.assignments) && input.assignments.length > 1 ? `${input.assignments.length} סריקות` : 'סריקה'}`,
    description: `שיוך טופסי היכרות סרוקים למועמדים: assignments = [{ file_id, applicant_id }] (עד 40; applicant_id: null מחזיר למגש). כרטיס אחד לכל השיוכים (או ביצוע מיד, לפי ההגדרות). שייך רק מה שזיהית בבירור. ${SCAN_HOWTO}`,
    input_schema: { type: 'object', properties: { assignments: { type: 'array', items: { type: 'object', properties: { file_id: { type: 'string' }, applicant_id: { type: ['string', 'null'] } }, required: ['file_id'] } } }, required: ['assignments'] },
    run: input => proposeAction(ACTIONS.find(e => e.key === 'assign_scan'), { assignments: (input.assignments ?? []).map(x => ({ fileId: x?.file_id, applicantId: x?.applicant_id ?? null })) }),
  });
  if (writes.length) tools.push({
    name: 'propose_admission_action', label: input => `מכין: ${byKey.get(input.action)?.title ?? input.action ?? ''}`.slice(0, 90),
    description: `כל פעולת כתיבה בקבלת התלמידים, כמו במסכים ובאותן הרשאות. action = אחת מהפעולות, params = הקלט שלה (* = חובה). לפי ההגדרות של האדמין: כרטיס אישור שממתין למשתמש, או ביצוע מיד. "(תמיד באישור)" = כרטיס אישור תמיד. הצע פעולה רק כשהמשתמש ביקש אותה. לפרטים מלאים על פעולה: admission_action_help.\n${writes.map(catalogLine).join('\n')}`,
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: writes.map(e => e.key) }, params: { type: 'object' } }, required: ['action'] },
    run: async input => {
      const e = byKey.get(input.action);
      if (!e || !writes.includes(e)) throw new Error('פעולה לא מוכרת');
      return proposeAction(e, input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {});
    },
  });
  tools.push(helpTool(mine));
  return tools;
}
/** פרטים מלאים על פעולה מהקטלוג: התיאור המלא וה־JSON Schema של הקלט */
function helpTool(list) {
  return {
    name: 'admission_action_help', label: input => `בודק איך עושים: ${input.action ?? ''}`.slice(0, 90),
    description: 'פרטים מלאים על פעולה של קבלת התלמידים מהכלים admission_read / propose_admission_action: מה היא עושה, ה־JSON Schema של params, והאם היא תמיד דורשת אישור.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: list.map(e => e.key) } }, required: ['action'] },
    run: async input => {
      const e = list.find(x => x.key === input.action);
      if (!e) throw new Error('פעולה לא מוכרת');
      return { action: e.key, title: e.title, kind: e.kind === 'write' && !e.aiDirect ? 'write' : 'read', description: e.description, params: e.input, alwaysConfirm: !!e.alwaysConfirm, mcpName: e.name };
    },
  };
}
