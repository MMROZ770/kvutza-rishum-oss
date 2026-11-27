// קבלת תלמידים: הליבה המשותפת לכל חלקי המודול בשרת (הרשאות, הגדרות, טעינת מועמד, היסטוריה, חישוב מחדש של השלב ושל "מה חסר").
// כל חלק (טפסים, אתר ציבורי, מעקב, התאמה, תכתובת, משרד) הוא קובץ src/adm-*.mjs משלו, ומקבל את אותו ctx מ־src/admissions.mjs.
import { can } from './permissions.mjs';
import { audit, getSetting } from './store.mjs';
import { newId } from './security.mjs';
import { intlPhone } from './phones.mjs';
import { deriveStage, placementCheck, openConditions, openRequests, stageLabel, ADM_PERMS } from '../public/adm-shared.mjs';

export const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// ===== הרשאות =====
// admissions.manage: הכל · admissions.view: צפייה במועמדים ובתיקים · admissions.grade: קביעת דרגה (רואה את הטפסים וההמלצה לצורך הדירוג)
// ברירת המחדל: רק אדמין ומנהל. משגיח מקבל רק מה שהמנהל נותן לו (למשל דירוג בלבד).
export function admCan(me, what) {
  if (!me) return false;
  const manage = can(me, ADM_PERMS.manage);
  if (what === 'manage') return manage;
  if (what === 'grade') return manage || can(me, ADM_PERMS.grade);
  if (what === 'view') return manage || can(me, ADM_PERMS.view);
  if (what === 'any') return manage || can(me, ADM_PERMS.view) || can(me, ADM_PERMS.grade);
  return false;
}
export function needAdm(me, what = 'view') {
  if (!me) throw fail(401, 'לא מחובר');
  if (!admCan(me, what)) throw fail(403, 'אין הרשאה');
}

// ===== הגדרות המודול (טבלת settings, מפתח admissions) =====
export const SETTINGS_KEY = 'admissions';
export const DEFAULT_SETTINGS = {
  season: '5788',                              // המחזור הנוכחי: אליו נכנסים טפסים חדשים
  seasons: [{ id: '5788', title: 'קבוצה תשפ״ח', kvutzaYear: 'תשפ״ח' }],
  autoApprove: true,                           // "מאושר לשיבוץ" נקבע לבד כשהתנאים מתקיימים (אחרת: בלחיצה של מנהל)
  handover: 'arrived',                         // מתי המועמד נפתח כתלמיד במסד התלמידים: manual | arrived | approved
  slaDays: 2,                                  // אחרי כמה ימים בלי תשובה מועמד מסומן "ממתין יותר מדי"
  slaRemind: true,                             // משימה יומית לאחראי על מועמדים שממתינים יותר מ־slaDays
  recommendationDays: 7,                       // אחרי כמה ימים בלי המלצה המועמד נכנס לתור "חסרה המלצה"
  showStatusToApplicant: true,                 // האזור האישי באתר מציג למועמד מה התקבל ומה חסר (לא את ההחלטה)
  showDecisionToApplicant: false,              // האם להציג למועמד גם את ההחלטה
  sensitiveAnswers: true,                      // לשמור תשובות לשאלות שסומנו "רגיש" (ת״ז, דרכון, מידע רפואי, משפחה ורקע), מוצפנות, בהסכמת התלמיד — החלטת המנהל 20.11.2026
  smsDailyCap: 600,                            // תקרה יומית של קודי אימות ב־SMS מהאתר הציבורי
  publicSite: null,                            // round 16: 'maintenance' (closed to all) | 'staff' | 'pilot' | 'open'. null = by the environment: the real server 'staff', the demo 'open'
  publicPilot: [],                             // round 16: in pilot, these emails and phones (and anyone opening an invite link) besides the staff
  publicBlocked: [],                           // round 16: when open, these emails and phones get no code
  publicClosedAllow: [],                       // round 21: when closed, only these emails and phones (staff or anyone) still get a code
  matchAuto: 0.85,                             // ציון התאמה שמעליו טופס משויך לבד
  matchSuggest: 0.55,                          // ציון שמעליו מוצעת התאמה לבדיקה
};
export async function admSettings(db) {
  const saved = await getSetting(db, SETTINGS_KEY, {});
  return { ...DEFAULT_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
}
export async function saveAdmSettings(db, me, patch) {
  const before = await admSettings(db);
  const next = { ...before };
  for (const key of Object.keys(DEFAULT_SETTINGS)) if (patch[key] !== undefined) next[key] = patch[key];
  await db.tx(async q => {
    await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [SETTINGS_KEY, JSON.stringify(next)]);
    await audit(q, { userId: me.id, action: 'admissions.settings', entity: 'settings', entityId: SETTINGS_KEY, before, after: next });
  });
  return next;
}
/** round 15: who the public site serves now. 'staff': a code goes only to an active staff member's email or phone (testing); 'open': everyone */
export const publicSiteMode = (settings, demo) => settings.publicSite ?? (demo ? 'open' : 'staff');

export const seasonTitle = (settings, id) => settings.seasons.find(s => s.id === id)?.title ?? id;

// ===== נרמול של פרטים מזהים =====
export const normEmail = v => String(v ?? '').trim().toLowerCase();
export const normPhone = v => intlPhone(v);
/** תשע הספרות האחרונות: להשוואת מספרים שנכתבו עם קידומת שונה */
export const phoneTail = v => String(v ?? '').replace(/\D/g, '').slice(-9);
/** שם להשוואה: בלי ניקוד, גרשיים, מקפים ורווחים כפולים. אותיות סופיות נשארות כמו שהן. */
export const normName = v => String(v ?? '').normalize('NFKC').replace(/[֑-ׇ]/g, '').replace(/["'`׳״’‘“”.,]/g, '').replace(/[-־–—_]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

// ===== מועמד =====
const COLUMNS = {
  id: 'id', no: 'no', season: 'season', firstName: 'first_name', lastName: 'last_name', nickname: 'nickname', birthDate: 'birth_date',
  phone: 'phone', email: 'email', phones: 'phones', emails: 'emails', fatherName: 'father_name', motherName: 'mother_name',
  fatherEmail: 'father_email', motherEmail: 'mother_email', fatherPhone: 'father_phone', motherPhone: 'mother_phone', city: 'city', country: 'country',
  yeshiva: 'yeshiva', yeshivaId: 'yeshiva_id', photoFile: 'photo_file', details: 'details', stage: 'stage', stageManual: 'stage_manual',
  grade: 'grade', gradeNote: 'grade_note', gradedBy: 'graded_by', gradedAt: 'graded_at', gradeHint: 'grade_hint',
  decision: 'decision', decisionNote: 'decision_note', decidedBy: 'decided_by', decidedAt: 'decided_at', conditions: 'conditions', requests: 'requests',
  track: 'track', officeAcceptedAt: 'office_accepted_at', officeAcceptedBy: 'office_accepted_by', unionReportedAt: 'union_reported_at', unionReportedBy: 'union_reported_by',
  arrivedAt: 'arrived_at', arrivedBy: 'arrived_by', assemblyAt: 'assembly_at', assemblyBy: 'assembly_by', assemblyPhone: 'assembly_phone', introFile: 'intro_file',
  approvedAt: 'approved_at', approvedBy: 'approved_by', hold: 'hold', holdNote: 'hold_note', studentId: 'student_id', handedAt: 'handed_at', handedBy: 'handed_by',
  assignedTo: 'assigned_to', waitingSince: 'waiting_since', lastInAt: 'last_in_at', lastOutAt: 'last_out_at', missing: 'missing', tags: 'tags', note: 'note',
  mergedInto: 'merged_into', createdBy: 'created_by', createdAt: 'created_at', updatedAt: 'updated_at',
};
/** שם העמודה במסד של שדה מועמד (camelCase → snake_case), או undefined */
export const columnOf = key => COLUMNS[key];
/**
 * עמודת date מהמסד כ־YYYY-MM-DD, בלי שהיום יזוז. שני המנהלים מחזירים Date אחר: PGlite (הדגמה ובדיקות) מחזיר חצות לפי UTC,
 * ו־node-postgres (ייצור) מחזיר חצות לפי השעון המקומי. לכן: חצות UTC בדיוק נקרא בשעון UTC, וכל דבר אחר בשעון המקומי.
 */
export function isoDate(v) {
  if (v == null) return null;
  if (!(v instanceof Date)) return String(v).slice(0, 10);
  const pad = n => String(n).padStart(2, '0');
  const utcMidnight = v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0;
  return utcMidnight ? `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}` : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

/** שורה מהמסד → מועמד בשמות camelCase (תאריך לידה כ־YYYY-MM-DD) */
export function applicantOut(row) {
  if (!row) return null;
  const out = {};
  for (const [key, column] of Object.entries(COLUMNS)) out[key] = row[column] ?? null;
  out.birthDate = isoDate(row.birth_date);
  out.conditions = row.conditions ?? [];
  out.requests = row.requests ?? [];
  out.details = row.details ?? {};
  for (const k of ['phones', 'emails', 'missing', 'tags']) out[k] = row[COLUMNS[k]] ?? [];
  return out;
}
export async function loadApplicant(q, id) {
  return applicantOut((await q.query('SELECT * FROM adm_applicants WHERE id = $1', [String(id ?? '')])).rows[0]);
}
/** מועמד קיים שלא מוזג לאחר, או שגיאה 404 */
export async function needApplicant(q, id) {
  const a = await loadApplicant(q, id);
  if (!a) throw fail(404, 'המועמד לא נמצא');
  return a;
}

/** רישום בהיסטוריה של המועמד (מוצג בתיק). actor: staff | applicant | recommender | system | office */
export async function logEvent(q, applicantId, kind, data = {}, { actor = 'staff', userId = null } = {}) {
  await q.query('INSERT INTO adm_events (applicant_id, actor, user_id, kind, data) VALUES ($1,$2,$3,$4,$5)', [applicantId, actor, userId, kind, JSON.stringify(data ?? {})]);
}

/** השדות שנלקחים מפרטים מזהים של טופס (extractIdent ב־public/adm-form-core.mjs) אל שורת המועמד */
const IDENT_FIELDS = ['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherEmail', 'motherEmail', 'fatherPhone', 'motherPhone', 'city', 'country', 'yeshiva'];
const uniq = list => [...new Set(list.filter(Boolean))];

/**
 * פתיחת תיק מועמד חדש מפרטים מזהים. מחזיר את המועמד.
 * @param q חיבור (db או טרנזקציה) · ident: כמו extractIdent · source: מה פתח את התיק (submission | recommendation | office | staff | import)
 */
export async function createApplicant(q, { season, ident = {}, createdBy = null, source = 'staff', actor = 'system' }) {
  const id = `ap-${newId(8)}`;
  const cols = ['id', 'season', 'created_by'];
  const vals = [id, season, createdBy];
  for (const key of IDENT_FIELDS) { if (ident[key] != null && ident[key] !== '') { cols.push(COLUMNS[key]); vals.push(ident[key]); } }
  cols.push('phones', 'emails');
  vals.push(uniq([...(ident.phones ?? []), ident.phone, ident.fatherPhone, ident.motherPhone]), uniq([...(ident.emails ?? []), ident.email, ident.fatherEmail, ident.motherEmail]));
  if (ident.photo) { cols.push('photo_file'); vals.push(ident.photo); }
  const row = (await q.query(`INSERT INTO adm_applicants (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, vals)).rows[0];
  await logEvent(q, id, 'applicant.created', { source }, { actor, userId: createdBy });
  return applicantOut(row);
}

/**
 * השלמת פרטי המועמד מטופס שהתווסף לתיק: ממלא רק שדות ריקים (overwrite: גם שדות מלאים), ומוסיף טלפונים ומיילים לרשימות.
 */
export async function applyIdent(q, applicantId, ident = {}, { overwrite = false } = {}) {
  const a = await needApplicant(q, applicantId);
  const sets = [];
  const vals = [applicantId];
  const put = (column, value) => { vals.push(value); sets.push(`${column} = $${vals.length}`); };
  for (const key of IDENT_FIELDS) {
    const v = ident[key];
    if (v == null || v === '') continue;
    if (overwrite || a[key] == null || a[key] === '') put(COLUMNS[key], v);
  }
  if (ident.photo && (overwrite || !a.photoFile)) put('photo_file', ident.photo);
  put('phones', uniq([...a.phones, ...(ident.phones ?? []), ident.phone, ident.fatherPhone, ident.motherPhone]));
  put('emails', uniq([...a.emails, ...(ident.emails ?? []), ident.email, ident.fatherEmail, ident.motherEmail]));
  await q.query(`UPDATE adm_applicants SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
}

/** העובדות שלפיהן מחושבים השלב ו"מה חסר": כמה שאלונים והמלצות יש בתיק, האם יש פרט קשר מאומת, רשומה מהמשרד, שאלות חובה חסרות */
export async function applicantFacts(q, applicantId) {
  const subs = (await q.query(`SELECT s.id, s.form_id, s.contacts, s.submitted_at, f.kind FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id
    WHERE s.applicant_id = $1 AND s.status = 'submitted' ORDER BY s.submitted_at`, [applicantId])).rows;
  const office = (await q.query('SELECT count(*)::int AS n FROM adm_office_records WHERE applicant_id = $1', [applicantId])).rows[0].n;
  const questionnaires = subs.filter(s => s.kind === 'applicant');
  const recommendations = subs.filter(s => s.kind === 'recommendation');
  const verified = questionnaires.some(s => (s.contacts ?? []).some(c => c.verifiedAt));
  return { questionnaires: questionnaires.length, recommendations: recommendations.length, verified, office: office > 0,
    firstSubmittedAt: questionnaires[0]?.submitted_at ?? null };
}

/**
 * חישוב מחדש של תיק מועמד אחרי כל שינוי: מה חסר, האישור לשיבוץ (כשהוא אוטומטי) והשלב. קוראים לזה אחרי כל כתיבה שנוגעת למועמד.
 * extraMissing: חלקים אחרים יכולים להוסיף קודים (למשל 'answers' כשיש שאלות חובה שלא נענו).
 * @returns המועמד המעודכן
 */
export async function recompute(db, applicantId, { now = () => new Date(), userId = null, extraMissing = null } = {}) {
  const settings = await admSettings(db);
  return db.tx(async q => {
    const row = (await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [applicantId])).rows[0];
    if (!row) return null;
    const a = applicantOut(row);
    if (a.mergedInto) return a;
    const facts = await applicantFacts(q, applicantId);
    const missing = [];
    if (!facts.questionnaires) missing.push('questionnaire');
    if (!facts.recommendations) missing.push('recommendation');
    if (facts.questionnaires && !facts.verified) missing.push('contact');
    if (facts.questionnaires && !a.photoFile) missing.push('photo');
    const keepAnswers = extraMissing ? extraMissing.includes('answers') : a.missing.includes('answers');
    if (keepAnswers) missing.push('answers');
    if (openRequests(a).length) missing.push('request');
    if (['office', 'both'].includes(a.track) && !facts.office) missing.push('office');
    if (openConditions(a).length) missing.push('conditions');
    if (a.assemblyAt && !a.introFile) missing.push('intro');

    // האישור לשיבוץ: נקבע לבד כשהתנאים מתקיימים, ומתבטל לבד כשהם מפסיקים להתקיים (אם נקבע לבד)
    const check = placementCheck(a);
    let approvedAt = a.approvedAt;
    let approvedBy = a.approvedBy;
    if (settings.autoApprove && check.ok && !approvedAt) { approvedAt = now(); approvedBy = 'auto'; }
    if (!check.ok && approvedAt) { approvedAt = null; approvedBy = null; }
    const stage = a.stageManual ? a.stage : deriveStage({ ...a, approvedAt }, { questionnaire: facts.questionnaires > 0, recommendation: facts.recommendations > 0 });

    await q.query('UPDATE adm_applicants SET missing = $2, approved_at = $3, approved_by = $4, stage = $5, updated_at = now() WHERE id = $1', [applicantId, missing, approvedAt, approvedBy, stage]);
    if (stage !== a.stage) await logEvent(q, applicantId, 'stage.changed', { from: a.stage, to: stage, label: stageLabel(stage) }, { actor: userId ? 'staff' : 'system', userId });
    if (!a.approvedAt && approvedAt) await logEvent(q, applicantId, 'placement.approved', { auto: approvedBy === 'auto' }, { actor: approvedBy === 'auto' ? 'system' : 'staff', userId });
    if (a.approvedAt && !approvedAt) await logEvent(q, applicantId, 'placement.revoked', { blockers: check.blockers }, { actor: 'system', userId });
    return { ...a, missing, approvedAt, approvedBy, stage };
  });
}

/** רישום ביומן הביקורת הכללי של המערכת (ניהול ← יומנים), נוסף על ההיסטוריה שבתיק */
export const admAudit = (q, me, action, entityId, after = null, before = null) =>
  audit(q, { userId: me?.id ?? null, action: `admissions.${action}`, entity: 'admission', entityId: String(entityId ?? ''), before, after });

/** פרטי קשר מוסתרים לחצאין, להצגה באתר הציבורי וביומנים */
export function maskContact(kind, value) {
  const s = String(value ?? '');
  if (kind === 'email') { const [a, d] = s.split('@'); return `${a.slice(0, 2)}…@${d ?? ''}`; }
  return s.length > 6 ? `${s.slice(0, 4)}…${s.slice(-3)}` : '…';
}
