// הממשק של האזור האישי להורים (kvutza-parents-portal). האזור האישי קורא וכותב רק דרך כאן, ומערכת הרישום היא המקור היחיד שלו.
//
// - אותו אימות כמו שאר הממשק החיצוני (Authorization: Bearer, src/integration.mjs), אבל רק עם המפתח של האזור האישי
//   (RISHUM_PORTAL_TOKEN, ובזמן החלפה גם RISHUM_PORTAL_TOKEN_NEXT). מפתח שנוצר במערכת, גם עם כל התחומים, נדחה כאן (403),
//   ושום דבר לא נרשם בשמו ביומן. היוצא מן הכלל לגרסה אחת: הנתיב של סבב 10 (GET portal/student). ובכיוון ההפוך, המפתח של
//   האזור האישי נדחה בשאר הממשק החיצוני (src/integration.mjs).
// - כל בקשה נעשית בשם מי שמחובר לאזור האישי: viewer = המייל שלו (או הטלפון, בכניסה של תלמיד בסמס), ו־role = family או staff.
//   הם נשלחים בכותרות X-Portal-Viewer ו־X-Portal-Role (מקודדים באחוזים), ולא בכתובת: השרת המארח רושם כל כתובת ביומן שלו.
//   הכתובת (viewer=, role=) עדיין מתקבלת לגרסה אחת.
//   מערכת הרישום עצמה בודקת מי הוא (src/portal-core.mjs): הורה או תלמיד רואים רק את הילדים שלהם, ואיש צוות חייב להיות
//   משתמש פעיל כאן ורואה רק את התלמידים שבהיקף שלו. כל דבר אחר מקבל "לא נמצא", כך שאי אפשר לדעת אם תלמיד קיים.
// - האדמין קובע כאן (ההגדרה portal) אם האזור האישי פתוח, מה מוצג בו ומה מותר לעשות בו. האזור האישי לא מחליט כלום בעצמו.
// - רק מסמכים חיצוניים. הערות פנימיות ומסמכים פנימיים לא יוצאים מכאן לעולם.
import { listDocuments, readDocument, downloadName } from './documents.mjs';
import { localDate } from './schedule.mjs';
import { hebrewDate } from '../public/hebrew.mjs';       // אותו כתיב של התאריך העברי כמו בשאר הכרטיס ("ט׳ במרחשון")
import { sha256 } from './security.mjs';
import { loadPrincipal, displayNames } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { formatPhone, intlPhone } from './phones.mjs';
import { createThrottle } from './throttle.mjs';
import { recordFault } from './faults.mjs';
import { portalCodeText } from './code-messages.mjs';
import { nameMatches } from '../public/names.mjs';
import { normalizeEmail, phoneKey, parseViewerValues, familyStudents as linkedStudents, resolveViewer, allowedStudent, logActivity, RELATION_LABEL } from './portal-core.mjs';
import { portalSettings, REMOVED_LOGIN } from './portal-settings.mjs';
import { buildProfile, buildAttendance } from './portal-card.mjs';
import { editableFor, EDIT_FIELDS, STUDENT_LOCKED, LOCKED } from './portal-profile.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
/** משתמש מערכת בלי גישה למסמכים פנימיים (כמו בממשק החיצוני) */
const PORTAL_READER = { id: 'system-portal', name: 'system', role: 'admin', overrides: new Map([['documents.internal', false]]), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };
/** תמונות שמותר להעביר לאתר אחר (בלי SVG, שיכול להכיל קוד) */
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DENIED_TEXT = {
  maintenance: 'האזור האישי סגור כרגע. נעדכן כשייפתח.', closed: 'האזור האישי עדיין לא נפתח. נעדכן כשייפתח.', pilot: 'האזור האישי פתוח כרגע לקבוצת בדיקה בלבד. נעדכן כשייפתח לכולם.',
  blocked: 'הכניסה לאזור האישי חסומה לחשבון הזה. לבירור אפשר לפנות להנהלת הישיבה.', unknown: null, 'sms-off': 'כניסה בקוד בסמס אינה זמינה כרגע.',
  'group-off': 'האזור האישי אינו פתוח להורים של תלמידי הקבוצה הזו. לבירור אפשר לפנות להנהלת הישיבה.',
};
/**
 * Task 4.4 (R1): the reason as the portal is told it. An account whose students are all suspended gets exactly the answer of an
 * address that is not on any card ('unknown', no sentence): no code is sent, and nothing tells that the address is known. The
 * real reason ('suspended') stays inside, for the staff's log (POST activity).
 */
const outward = reason => (reason === 'suspended' ? 'unknown' : reason);

export { normalizeEmail, phoneKey };
/**
 * ערך שהאזור האישי שלח בכותרת של הבקשה (X-Portal-Viewer, X-Portal-Role, X-Portal-Q), או null.
 * הכתובת של ההורה והשם שמחפשים לא נשלחים בכתובת הבקשה, כי השרת המארח רושם כל כתובת ביומן שלו.
 * הערך מקודד באחוזים (encodeURIComponent), כי כותרת לא נושאת עברית.
 */
export function portalHeader(req, name) {
  const raw = req?.headers?.[name];
  if (typeof raw !== 'string' || !raw || raw.length > 1000) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
}
/**
 * מי מבקש: { kind: 'email'|'phone', value, role }. קודם מהכותרות X-Portal-Viewer ו־X-Portal-Role;
 * אם אין כותרת, מ־viewer ו־role שבכתובת (נשאר לגרסה אחת, עד שהאזור האישי החדש עולה).
 */
export const parseViewer = (url, req = null) => parseViewerValues(portalHeader(req, 'x-portal-viewer') ?? url.searchParams.get('viewer'),
  portalHeader(req, 'x-portal-role') ?? url.searchParams.get('role') ?? 'family');
/** התלמידים שהמבקש רשאי לראות כבן משפחה (נשאר כאן לתאימות; המימוש ב־portal-core.mjs) */
export const familyStudents = (db, viewer, today) => linkedStudents(db, viewer, today);

let gradesFlag = new WeakMap();
/** האם למבחנים יש הגדרה "הציונים מוצגים להורים" (מיגרציה 026 של סבב 10). בלעדיה: כל הציונים מוצגים. */
async function hasGradesToParents(db) {
  const hit = gradesFlag.get(db);
  if (hit && Date.now() - hit.at < 300_000) return hit.exists;
  let exists = false;
  try {
    exists = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'events' AND column_name = 'grades_to_parents'")).rows.length > 0;
  } catch { exists = false; }
  gradesFlag.set(db, { at: Date.now(), exists });
  return exists;
}
/** לבדיקות: לשכוח את מה שנבדק במסד */
export function resetPortalApiCache() { gradesFlag = new WeakMap(); }

/** round 22: how often the portal may ask to send a code (POST portal/code): per number, and for all numbers together */
const WA_CODE_RATES = { phone: { max: 5, windowMs: 15 * 60_000 }, phoneDay: { max: 12, windowMs: 24 * 60 * 60_000 }, all: { max: 300, windowMs: 15 * 60_000 } };

/**
 * @param {{ db: any, now?: () => Date, client: Function, portal?: { profile: any, messages: any, notify: any, previews: any }|null,
 *   codes?: { active: () => Promise<boolean>, whatsapp: ((phone: string, code: string) => Promise<any>)|null,
 *     sms?: { on: () => boolean, capReached: () => Promise<boolean>, send: (phone: string, text: string) => Promise<any> } }|null }} deps
 * portal: המודולים של האזור האישי (עריכות, הודעות, התראות). בלעדיהם הממשק הוא קריאה בלבד, כמו בסבב 10.
 * codes (round 22): the switch "קודי אימות גם בוואטסאפ" (src/wa-codes.mjs), the sender of a code by WhatsApp, and the Israeli SMS
 *   (whether it is set up, the admission form's daily cap, the sender).
 */
export function portalApiRoutes({ db, now = () => new Date(), client, portal = null, codes = null }) {
  const waLimits = createThrottle({ clock: () => now().getTime() });
  /**
   * אימות המפתח. הממשק של האזור האישי פתוח רק למפתח של האזור האישי (RISHUM_PORTAL_TOKEN): מפתח אחר, גם עם כל התחומים,
   * לא קורא ממנו כרטיס של משפחה, לא מוריד סיכום נוכחות, ושום דבר לא נרשם בשמו ביומן הפעילות.
   * legacy: רק הנתיב של סבב 10 (GET portal/student), שנשאר פתוח גרסה אחת גם למפתח שנוצר במערכת עם התחומים students ו־documents.
   * מחזיר { portalKey, grades }.
   */
  async function key(req, { legacy = false } = {}) {
    const c = await client(req, 'students', { portal: true });
    const portalKey = c.id === 'api-portal';
    if (!portalKey && !legacy) throw fail(403, 'only the portal key may do this');
    if (!portalKey && !c.scopes.includes('documents')) throw fail(403, 'scope not granted: documents');
    return { portalKey, grades: portalKey || c.scopes.includes('grades') };
  }
  /** אימות המפתח והמבקש: מהכותרות של הבקשה, ואם אין, מהכתובת (או מגוף הבקשה בכתיבה) */
  async function caller(req, url, body = null, { legacy = false } = {}) {
    const k = await key(req, { legacy });
    const viewer = body ? parseViewerValues(portalHeader(req, 'x-portal-viewer') ?? body.viewer, portalHeader(req, 'x-portal-role') ?? body.role ?? 'family') : parseViewer(url, req);
    if (viewer.role === 'staff' && !k.portalKey) throw fail(403, 'staff reads need the portal key');
    return { ...k, viewer };
  }
  const today = () => localDate(now());
  const allow = (viewer, id) => allowedStudent(db, viewer, String(id ?? ''), { today: today() });
  const roleOf = access => (access.relation === 'staff' ? 'staff' : access.relation);
  const note = (viewer, access, action, detail = {}) => logActivity(db, { viewer, role: roleOf(access), studentId: access.id, action, detail });
  const need = () => { if (!portal) throw fail(503, 'השירות הזה אינו זמין כרגע. נסו שוב בעוד כמה דקות.'); return portal; };
  /**
   * מה מוצג למבקש הזה: תלמיד שנכנס בעצמו רואה מסמכים וציונים (עם המבחנים הסרוקים) רק כשגם המתג "לתלמיד" דלוק
   * (show.studentDocuments, show.studentGrades). הורה ואיש צוות: לפי documents ו־grades בלבד.
   */
  const shownFor = (access, mayGrades = true) => {
    const sh = access.settings.show, student = access.relation === 'student';
    // round 22 (test report, finding 5): a staff member sees in the portal only what his own permissions show him in the system
    const staffDocs = access.relation !== 'staff' || can(access.staff, 'documents.external');
    return { documents: sh.documents && staffDocs && (!student || sh.studentDocuments === true), grades: sh.grades && mayGrades && (!student || sh.studentGrades !== false),
      scans: staffDocs, notes: access.relation !== 'staff' || can(access.staff, 'notes.view_external') };
  };
  /** הערות חיצוניות של התלמיד (מה שהצוות כתב כדי שההורים יראו), 50 האחרונות. הערה פנימית לא נקראת כאן בכלל. */
  /** round 21: the students of an account, with the version of each one's photo (the portal shows the picture to switch students) */
  async function withPhotos(students) {
    const shown = (await portalSettings(db)).show.photo;
    const rows = shown && students.length ? (await db.query('SELECT student_id, mime, updated_at FROM student_photos WHERE student_id = ANY($1::text[])', [students.map(s => s.id)])).rows : [];
    const v = new Map(rows.filter(r => PHOTO_TYPES.has(r.mime)).map(r => [r.student_id, new Date(r.updated_at).getTime()]));
    return students.map(s => ({ id: s.id, name: s.name, relation: s.relation, photoVersion: v.get(s.id) ?? null }));
  }
  async function externalNotes(id) {
    const rows = (await db.query(`SELECT id, body_plain, created_at FROM student_notes WHERE student_id = $1 AND visibility = 'external' AND deleted_at IS NULL AND body_plain IS NOT NULL AND btrim(body_plain) <> ''
      ORDER BY created_at DESC, id DESC LIMIT 50`, [id])).rows;
    return rows.map(r => { const day = localDate(new Date(r.created_at)); return { id: Number(r.id), text: r.body_plain, date: day, hebrewDate: hebrewDate(day) }; });
  }

  async function grades(id) {
    const shown = (await hasGradesToParents(db)) ? 'AND e.grades_to_parents' : '';
    const rows = (await db.query(`SELECT e.id, e.title, e.on_date::text AS day, e.max_grade, i.grade, d.id AS doc_id, d.title AS doc_title, d.mime AS doc_mime
      FROM event_invitees i JOIN events e ON e.id = i.event_id
      LEFT JOIN documents d ON d.id = i.document_id AND d.deleted_at IS NULL AND d.visibility = 'external' AND d.student_id = i.student_id
      WHERE i.student_id = $1 AND e.kind = 'exam' ${shown} AND e.deleted_at IS NULL AND e.cancelled_at IS NULL AND i.removed_at IS NULL
        AND (i.grade IS NOT NULL OR d.id IS NOT NULL)
      ORDER BY e.on_date DESC, e.id`, [id])).rows;
    const exams = rows.map(r => {
      const maxGrade = r.max_grade == null ? 100 : Number(r.max_grade);
      const grade = r.grade == null ? null : Number(r.grade);
      return { id: r.id, title: r.title, date: r.day, hebrewDate: hebrewDate(r.day), maxGrade, grade,
        percent: grade == null ? null : Math.round((grade / (maxGrade || 100)) * 100),
        scan: r.doc_id ? { documentId: r.doc_id, title: r.doc_title, mime: r.doc_mime } : null };
    });
    const graded = exams.filter(e => e.percent != null);
    return { exams, average: graded.length ? Math.round(graded.reduce((a, e) => a + e.percent, 0) / graded.length) : null };
  }

  /**
   * מבחנים סרוקים של התלמיד: מזהה המסמך ← האם מותר להציג אותו. מבחן סרוק הולך אחרי הציונים: הוא מוצג רק כשהציונים
   * מוצגים באזור האישי, וכשבמבחן עצמו נקבע שהציונים מוצגים להורים (הציון כתוב על הדף).
   */
  async function examScans(id, showGrades) {
    const flag = (await hasGradesToParents(db)) ? 'e.grades_to_parents' : 'true';
    const rows = (await db.query(`SELECT i.document_id, (${flag} AND e.deleted_at IS NULL AND e.cancelled_at IS NULL AND i.removed_at IS NULL) AS shown
      FROM event_invitees i JOIN events e ON e.id = i.event_id WHERE i.student_id = $1 AND i.document_id IS NOT NULL AND e.kind = 'exam'`, [id])).rows;
    const map = new Map();
    for (const r of rows) map.set(String(r.document_id), (map.get(String(r.document_id)) ?? false) || (showGrades && r.shown === true));
    return map;
  }

  async function documents(id, showGrades = true) {
    const scans = await examScans(id, showGrades);
    const list = (await listDocuments(db, PORTAL_READER, id)).filter(d => d.visibility === 'external' && scans.get(String(d.id)) !== false);
    const exams = new Map((await db.query(`SELECT i.document_id, e.id, e.title, e.on_date::text AS day FROM event_invitees i JOIN events e ON e.id = i.event_id
      WHERE i.student_id = $1 AND i.document_id IS NOT NULL AND i.removed_at IS NULL AND e.deleted_at IS NULL`, [id])).rows
      .map(r => [r.document_id, { id: r.id, title: r.title, date: r.day, hebrewDate: hebrewDate(r.day) }]));
    // מסמך מהאזור האישי ששמו נקבע כאן (titled): האזור האישי מציג את השם הזה; אחרת הוא מציג את שם הקובץ המקורי שלו
    const titled = new Set((await db.query('SELECT doc_id FROM document_overrides WHERE doc_id = ANY($1) AND title IS NOT NULL', [list.filter(d => d.source === 'portal').map(d => d.id)])).rows.map(r => r.doc_id));
    return list.map(d => ({ id: d.id, title: d.title, category: d.category ?? null, mime: d.mime, size: d.size ?? null,
      date: d.createdAt ? new Date(d.createdAt).toISOString() : null, source: d.source ?? 'rishum', titled: d.source !== 'portal' || titled.has(d.id), exam: exams.get(d.id) ?? null }));
  }

  async function photoRow(id) {
    const row = (await db.query('SELECT mime, bytes, updated_at FROM student_photos WHERE student_id = $1', [id])).rows[0];
    return row && PHOTO_TYPES.has(row.mime) ? row : null;
  }

  /** אנשי הקשר: הרשימה שהאדמין קבע, ולפניה (אם הופעל) המשגיחים של הקבוצה של התלמיד */
  async function contacts(settings, studentId) {
    if (!settings.show.contacts) return [];
    // round 15: a contact with groups or classes is shown only to the families of a student in one of them (the mashgiach of the group, the class rav)
    const st = studentId ? (await db.query('SELECT group_id, ARRAY(SELECT class_id FROM class_members m WHERE m.student_id = students.id) AS class_ids FROM students WHERE id = $1', [studentId])).rows[0] : null;
    const reaches = c => (!c.groups?.length && !c.classes?.length) || (!!st && ((c.groups ?? []).includes(st.group_id) || (c.classes ?? []).some(x => (st.class_ids ?? []).includes(x))));
    const list = settings.contacts.filter(reaches).map(c => ({ name: c.name, role: c.role, phone: c.phone ? { value: c.phone, text: formatPhone(c.phone) } : null, whatsapp: c.whatsapp, email: c.email }));
    if (!settings.contactsMashgiach || !studentId || !st) return list;
    // by_class: the rabbi comes to this student through a class only (a class rav), not through the group (the mashgiach)
    const users = (await db.query(`SELECT u.id, u.display_name, u.role, u.phone, u.email, bool_and(sc.scope_kind = 'class') AS by_class FROM users u JOIN user_scopes sc ON sc.user_id = u.id
      WHERE u.is_active AND u.deleted_at IS NULL AND u.role IN ('mashgiach', 'rav_kita')
        AND ((sc.scope_kind = 'group' AND sc.scope_id = $1) OR (sc.scope_kind = 'class' AND sc.scope_id = ANY($2::text[])))
      GROUP BY u.id, u.display_name, u.role, u.phone, u.email ORDER BY bool_and(sc.scope_kind = 'class'), u.display_name`, [st.group_id ?? '', st.class_ids ?? []])).rows;
    const known = new Set(list.map(c => c.name));
    // round 15, the user: the label is just "משגיח" (a class rav: "רב הכיתה"), and a rabbi's number opens a WhatsApp chat too
    return [...users.filter(u => !known.has(u.display_name)).map(u => ({ name: u.display_name, role: u.role === 'rav_kita' || u.by_class ? 'רב הכיתה' : 'משגיח', phone: u.phone ? { value: u.phone, text: formatPhone(u.phone) } : null, whatsapp: !!u.phone, email: u.email ?? null, own: true })), ...list];
  }

  const routes = {
    // ===== הגדרות וכניסה =====
    /** מה האזור האישי צריך לדעת לפני שמישהו נכנס: האם הוא פתוח, ואילו דרכי כניסה פעילות. בלי פרטים של אף אחד. */
    'GET /api/v1/portal/config': async ({ req }) => {
      await key(req);
      const s = await portalSettings(db);
      // round 22: whatsappCodes = the switch "קודי אימות גם בוואטסאפ" is on (and WhatsApp can send): a phone gets its code by SMS and
      // by WhatsApp together (through POST portal/code; a number that is not Israeli or American: WhatsApp only)
      // task 4.4: without the removed switch login.suspended (whatever is stored, a suspended student's family never enters)
      const login = Object.fromEntries(Object.entries(s.login).filter(([k]) => !REMOVED_LOGIN.has(k)));
      return { open: s.open, closedText: s.closedText || null, login, show: s.show, notifications: { enabled: s.notifications.enabled }, url: s.url,
        whatsappCodes: !!(await codes?.active?.()) };
    },

    /**
     * Round 22: the portal's own sign-in code, sent from here while the switch "קודי אימות גם בוואטסאפ" is on: by WhatsApp to any
     * number (the portal has no WhatsApp), and by SMS to an Israeli number (+972; the portal's own SMS reaches American numbers only),
     * through the admission form's Israeli SMS and under its daily cap. An American number's SMS stays the portal's own.
     * body: { phone (as typed or E.164), code (4 to 8 digits, the portal's code) }. Only to a number that signs in to the portal now
     * (GET portal/login gave it a role), so a leaked key cannot send codes anywhere. Both channels are awaited, each on its own.
     * 200 { whatsapp: { sent, reason? }, sms: { sent, reason? } | null }. sms is null when no SMS was to go from here (not +972).
     *   reason: off (the switch is off; then nothing is sent and sms is null) · send-failed (a fault is recorded, the number masked) ·
     *   no-provider / cap (the SMS only: no Israeli SMS, or the daily cap) · or the reason of GET portal/login (unknown, closed, sms-off…).
     * 400 bad phone or code · 401 / 403 the key · 429 { retryAfter } (5 for a number in 15 minutes, 12 a day; 300 for all in 15 minutes).
     */
    'POST /api/v1/portal/code': async ({ req, body }) => {
      await key(req);
      const phone = intlPhone(String(body?.phone ?? '').slice(0, 40));
      if (!phone) throw fail(400, 'bad phone');
      const code = String(body?.code ?? '');
      if (!/^\d{4,8}$/.test(code)) throw fail(400, 'bad code');
      if (!codes?.whatsapp || !(await codes.active?.())) return { whatsapp: { sent: false, reason: 'off' }, sms: null };
      for (const [k, rule] of [[`wa:${phone}`, WA_CODE_RATES.phone], [`waday:${phone}`, WA_CODE_RATES.phoneDay], ['waall', WA_CODE_RATES.all]]) {
        const r = waLimits.rate(k, rule);
        if (!r.ok) throw Object.assign(fail(429, 'בוצעו ניסיונות רבים. נסו שוב בעוד כמה דקות.'), { retryAfter: r.retryAfter });
      }
      const israeli = phone.startsWith('+972');
      // as parseViewerValues: the E.164, and whether it was typed with a country code (a foreign number counts only by its E.164)
      const typedRaw = String(body?.phone ?? '').trim();
      const viewer = { kind: 'phone', value: phoneKey(phone), role: 'family', e164: phone, local: !typedRaw.startsWith('+') && !typedRaw.startsWith('00') };
      const who = await resolveViewer(db, viewer, { today: today(), as: 'code' });
      if (!who.role) { const no = { sent: false, reason: outward(who.reason ?? 'unknown') }; return { whatsapp: no, sms: israeli ? { ...no } : null }; }
      const masked = `${phone.slice(0, 4)}…${phone.slice(-2)}`;
      const failed = async (what, error) => {
        console.error(`portal ${what} code not sent`, error?.message);
        await recordFault(db, { kind: 'portal', severity: 'warn', summary: what === 'sms' ? 'האזור האישי: קוד אימות ב־SMS לא נשלח' : 'האזור האישי: קוד אימות בוואטסאפ לא נשלח',
          details: { to: masked, reason: String(error?.message ?? '').slice(0, 200) } }).catch(() => {});
        return { sent: false, reason: 'send-failed' };
      };
      const viaWhatsApp = Promise.resolve().then(() => codes.whatsapp(phone, code)).then(() => ({ sent: true }), error => failed('whatsapp', error));
      const viaSms = !israeli ? Promise.resolve(null) : (async () => {
        if (!codes.sms?.on?.()) return { sent: false, reason: 'no-provider' };
        if (await codes.sms.capReached()) return { sent: false, reason: 'cap' };
        // counted against the daily cap when it is sent, as the admission form's codes
        // the role as the log shows it (ROLE_LABEL in src/portal-admin.mjs): a parent, or the student himself
        await logActivity(db, { viewer, role: who.students.some(s => s.relation === 'parent') ? 'parent' : 'student', action: 'code-sms', detail: {} });
        try { await codes.sms.send(phone, portalCodeText(code)); return { sent: true }; } catch (error) { return failed('sms', error); }
      })().catch(error => failed('sms', error));
      const [whatsapp, sms] = await Promise.all([viaWhatsApp, viaSms]);
      return { whatsapp, sms };
    },

    /**
     * מי המבקש (לפני שליחת קוד כניסה, ושוב אחרי אימות הקוד): { role: staff|family|null, name, students, reason, message }.
     * role=null: אין כניסה. reason: unknown (לא רשום) / closed / pilot / blocked. האזור האישי לא מגלה את הסיבה לפני אימות הקוד.
     * Task 4.4: an account whose students are all suspended is 'unknown' with no message, byte for byte as an address that is not
     * on any card, both before a code (as=code) and for a session that is open (as=family: the portal signs it out).
     * as: code (כניסה עם קוד; ברירת המחדל) / staff / family (חיבור קיים, לפי התפקיד שבו נפתח). ראו resolveViewer.
     */
    'GET /api/v1/portal/login': async ({ req, url }) => {
      await key(req);
      const viewer = parseViewerValues(portalHeader(req, 'x-portal-viewer') ?? url.searchParams.get('viewer'), 'family');
      const as = ['staff', 'family'].includes(url.searchParams.get('as')) ? url.searchParams.get('as') : 'code';
      const who = await resolveViewer(db, viewer, { today: today(), as });
      if (who.role === 'staff') return { role: 'staff', name: who.staff.name, students: [] };
      if (who.role === 'family') return { role: 'family', students: await withPhotos(who.students) };
      const reason = outward(who.reason);
      return { role: null, reason, message: (reason === 'closed' || reason === 'maintenance') && who.settings.closedText ? who.settings.closedText : DENIED_TEXT[reason] ?? null };
    },

    /** הילדים שהמבקש רשאי לראות. { students: [{ id, name, relation: parent|student }] } */
    'GET /api/v1/portal/family': async ({ req, url }) => {
      const { viewer } = await caller(req, url);
      if (viewer.role !== 'family') throw fail(400, 'family only');
      const who = await resolveViewer(db, viewer, { today: today(), as: 'family' });
      return { students: who.role === 'family' ? await withPhotos(who.students) : [] };
    },

    /** איש צוות: חיפוש תלמיד לפי שם (מתוך התלמידים שבהיקף שלו), לתצוגה באזור האישי */
    'GET /api/v1/portal/search': async ({ req, url }) => {
      const { viewer } = await caller(req, url);
      if (viewer.role !== 'staff') throw fail(400, 'staff only');
      const who = await resolveViewer(db, viewer, { today: today(), as: 'staff' });
      if (who.role !== 'staff') throw fail(404, 'not found');
      const q = String(portalHeader(req, 'x-portal-q') ?? url.searchParams.get('q') ?? '').trim().slice(0, 60);
      // round 15 (the user): an empty search lists everyone in the staff member's scope, and a search matches the group or the yeshiva too
      // round 22: a test group's students are found by a search, and are not in the list of everyone (src/test-groups.mjs)
      const rows = await cacheFor(db).students(who.staff, q ? { tests: true } : {});
      const names = displayNames(rows);
      const seen = new Set();
      const inText = (text, needle) => String(text ?? '').replace(/["״׳']/g, '').includes(needle.replace(/["״׳']/g, ''));
      const hits = rows.filter(s => !seen.has(s.id) && seen.add(s.id) && (s.status ?? 'active') !== 'left' && (!q || nameMatches(names.get(s.id) ?? '', q) || nameMatches(`${s.first_name ?? ''} ${s.last_name ?? ''}`, q) || nameMatches(`${s.first_name_full ?? ''} ${s.last_name ?? ''}`, q)
        || (q.length >= 2 && (inText(s.group_name, q) || inText(s.yeshiva_name, q)))));
      hits.sort((a, b) => String(names.get(a.id) ?? '').localeCompare(String(names.get(b.id) ?? ''), 'he'));
      return { students: hits.slice(0, 3000).map(s => ({ id: s.id, name: names.get(s.id) ?? `${s.first_name} ${s.last_name}`, group: s.group_name ?? null, yeshiva: s.yeshiva_name ?? null, status: s.status ?? 'active' })) };
    },

    // ===== הכרטיס =====
    /**
     * הכרטיס של תלמיד אחד, כפי שמי שמחובר רשאי לראות אותו: פרטים, נוכחות, ציונים, מסמכים, הודעות, התראות ואנשי קשר.
     * session: מזהה אטום של החיבור באזור האישי (לתדירות ההודעות). כל חלק שהאדמין כיבה (show) לא נשלח בכלל.
     * Approvals (the user, 2026-11-23): only the status "approved" in the seder they cover (attendance.days). approvals and requests
     * are always null: an approval's details, and its note (always internal to the staff), never leave for the portal.
     */
    'GET /api/v1/portal/card': async ({ req, url }) => {
      const { viewer, grades: mayGrades } = await caller(req, url);
      const access = await allow(viewer, url.searchParams.get('id'));
      const { settings } = access;
      const id = access.id;
      const session = String(url.searchParams.get('session') ?? '').slice(0, 64) || null;
      const profile = await buildProfile(db, id, access);
      if (!profile) throw fail(404, 'not found');
      const shown = shownFor(access, mayGrades);
      const family = access.relation !== 'staff';
      const [attendance, g, docs, photo, notes] = await Promise.all([
        // the same clock for the date, the publish hour and the seder still open for registration (not the date by now() and the hour by the machine's clock)
        settings.show.attendance ? buildAttendance(db, id, { today: today(), now: now() }) : null,
        shown.grades ? grades(id).then(g => shown.scans ? g : { ...g, exams: g.exams.map(e => ({ ...e, scan: null })) }) : null,
        shown.documents ? documents(id, shown.grades) : null,
        db.query('SELECT mime, updated_at FROM student_photos WHERE student_id = $1', [id]).then(r => r.rows[0]),
        // external notes: to the parents and the student (round 21), and to a staff member only with notes.view_external (round 22)
        settings.show.notes === true && shown.notes ? externalNotes(id) : null,
      ]);
      const editable = editableFor(access, settings, profile);
      // Task 4.4 (R1): the student's status goes to a staff member only. A family never opens a suspended student's card (and an
      // active or trial student's status tells it nothing), so status and statusLabel stay out of a family's card.
      // suspended: true (staff only), for the label "התלמיד מושהה: ההורים והתלמיד לא נכנסים" in "תצוגה כהורה".
      const suspended = !family && profile.student.status === 'suspended';
      const { status: _status, statusLabel: _statusLabel, ...familyStudent } = profile.student;
      const out = {
        // with "details" off only the name and group go out (and, to a staff member, "suspended" when it is so)
        student: settings.show.details ? (family ? familyStudent : profile.student) : { id: profile.student.id, name: profile.student.name, fullName: profile.student.fullName, group: profile.student.group,
          ...(suspended ? { status: 'suspended' } : {}) },
        ...(suspended ? { suspended: true } : {}),
        families: settings.show.details ? profile.families : [],
        relation: access.relation, relationLabel: RELATION_LABEL[access.parent ?? access.relation] ?? '',
        // מה שמוצג למבקש הזה בפועל (לתלמיד: גם לפי המתגים "לתלמיד")
        // without the removed switch "איחורים" (undefined is not sent): a late is presence in the portal (calc-line round)
        show: { ...settings.show, late: undefined, documents: shown.documents, grades: shown.grades },
        photo: settings.show.photo && photo && PHOTO_TYPES.has(photo.mime) ? { version: new Date(photo.updated_at).getTime() } : null,
        attendance,
        approvals: null,
        grades: g, documents: docs, notes,
        edit: { ...editable, labels: settings.show.details ? Object.fromEntries(EDIT_FIELDS.map(f => [f.key, f.label])) : {}, lockedText: STUDENT_LOCKED,      // round 22: a staff member too (he fills in as a parent does)
          // R3: אותו משפט, עם הכתובת כנתון נפרד (האזור האישי מציג אותה כקישור mailto)
          locked: access.relation === 'student' ? LOCKED : null,
          pending: portal && family && settings.show.details ? await portal.profile.pendingFor(id, viewer) : [] },
        requests: null,                     // round 22: no approval requests from the portal (docs/decisions.md)
        messages: portal ? await portal.messages.forViewer({ studentId: id, viewer, relation: access.relation, session }) : [],
        // הסיכום התקופתי הוא סיכום נוכחות: כשהנוכחות לא מוצגת אין לשונית התראות (וגם שום סיכום לא נשלח, src/portal-notify.mjs)
        notifications: portal && settings.notifications.enabled && settings.show.attendance && family && viewer.kind === 'email' ? await portal.notify.get(id, viewer, settings) : null,
        contacts: await contacts(settings, id),
      };
      return out;
    },

    /**
     * מה שההורים רואים בתיק של תלמיד אחד (הממשק של סבב 10; נשאר לתאימות):
     * { student, photo: { version } | null, grades, documents }
     */
    'GET /api/v1/portal/student': async ({ req, url }) => {
      const { viewer, grades: mayGrades } = await caller(req, url, null, { legacy: true });
      const access = await allow(viewer, url.searchParams.get('id'));
      const { id, settings } = access;
      const shown = shownFor(access, mayGrades);                           // גם כאן: מה שהאדמין כיבה לא נשלח
      const showGrades = shown.grades;
      const [g, docs, photo] = await Promise.all([showGrades ? grades(id) : null, shown.documents ? documents(id, showGrades) : [],
        db.query('SELECT mime, updated_at FROM student_photos WHERE student_id = $1', [id]).then(r => r.rows[0])]);
      return { student: id, photo: settings.show.photo && photo && PHOTO_TYPES.has(photo.mime) ? { version: new Date(photo.updated_at).getTime() } : null, grades: g, documents: docs };
    },

    /** קובץ של מסמך חיצוני אחד של התלמיד (כולל מבחן סרוק, וכולל מסמך שהועלה באזור האישי) */
    'GET /api/v1/portal/document': async ({ req, url }) => {
      const { viewer, grades: mayGrades } = await caller(req, url);
      const access = await allow(viewer, url.searchParams.get('student'));
      const shown = shownFor(access, mayGrades);
      if ((!shown.documents && !shown.grades) || !shown.scans) throw fail(404, 'not found');
      const d = await readDocument(db, PORTAL_READER, null, String(url.searchParams.get('id') ?? ''));
      if (!d || d.visibility !== 'external' || d.student_id !== access.id) throw fail(404, 'not found');
      // מבחן סרוק: רק כשהציונים שלו מוצגים (למבקש הזה). מסמך אחר: רק כשהמסמכים מוצגים. (אחרת אפשר היה להוריד לפי מזהה מה שכובה.)
      const scan = (await examScans(access.id, shown.grades)).get(String(d.id));
      if (scan === false || (scan === undefined && !shown.documents)) throw fail(404, 'not found');
      await note(viewer, access, 'document', { id: String(d.id).slice(0, 80), download: url.searchParams.get('download') === '1' });
      return { raw: d.bytes, type: d.mime, filename: downloadName(d.title, d.mime), inline: false };
    },

    /** תמונת התלמיד (JPEG / PNG / WebP בלבד) */
    'GET /api/v1/portal/photo': async ({ req, url }) => {
      const { viewer } = await caller(req, url);
      const access = await allow(viewer, url.searchParams.get('student'));
      if (!access.settings.show.photo) throw fail(404, 'not found');
      const row = await photoRow(access.id);
      if (!row) throw fail(404, 'not found');
      return { raw: Buffer.from(row.bytes), type: row.mime };
    },

    /** סיכום נוכחות כקובץ PDF. kind: daily / weekly / monthly, או custom עם from ו־to. paper: a4 / letter. */
    'GET /api/v1/portal/report': async ({ req, url }) => {
      const { viewer } = await caller(req, url);
      const access = await allow(viewer, url.searchParams.get('student'));
      if (!access.settings.show.attendance) throw fail(404, 'not found');
      const kind = ['daily', 'weekly', 'monthly', 'custom'].includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : 'weekly';
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      if (kind === 'custom' && (!ISO.test(from ?? '') || !ISO.test(to ?? '') || from > to || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 400)) throw fail(400, 'טווח התאריכים לא תקין: צריך תאריך התחלה ותאריך סיום, עד 400 ימים.');
      const r = await need().notify.report(access.id, { kind, from, to, paper: url.searchParams.get('paper') === 'letter' ? 'letter' : 'a4' });
      if (!r) throw fail(404, 'not found');
      await note(viewer, access, 'report', { kind, from: r.period.from, to: r.period.to });
      return { raw: r.pdf, type: 'application/pdf', filename: r.filename, inline: false };
    },

    // ===== כתיבה (רק עם המפתח של האזור האישי; המבקש בגוף הבקשה) =====
    /** יומן הפעילות: כניסה, יציאה, פתיחת תיק, וניסיון שנדחה. body: { viewer, role, action, student, detail } */
    'POST /api/v1/portal/activity': async ({ req, body }) => {
      await key(req);
      const viewer = parseViewerValues(portalHeader(req, 'x-portal-viewer') ?? body.viewer, (portalHeader(req, 'x-portal-role') ?? body.role) === 'staff' ? 'staff' : 'family');
      const action = ['login', 'logout', 'card', 'denied', 'photo'].includes(body.action) ? body.action : null;
      if (!action) throw fail(400, 'bad action');
      const detail = body.detail && typeof body.detail === 'object' ? Object.fromEntries(Object.entries(body.detail).slice(0, 8).map(([k, v]) => [String(k).slice(0, 30), typeof v === 'string' ? v.slice(0, 120) : typeof v === 'number' || typeof v === 'boolean' ? v : null])) : {};
      let role = 'unknown', studentId = null;
      if (action === 'denied') {
        role = 'unknown';
        // task 4.4: the portal was told 'unknown' for an account whose students are all suspended (GET login); the staff's log keeps
        // the real reason, "התלמיד מושהה"
        if (detail.reason == null || detail.reason === 'unknown') {
          const who = await resolveViewer(db, viewer, { today: today(), as: 'code' }).catch(() => null);
          if (who?.reason === 'suspended') detail.reason = 'suspended';
        }
      }
      else if (body.student) { const access = await allow(viewer, body.student); role = roleOf(access); studentId = access.id; }
      else { const who = await resolveViewer(db, viewer, { today: today(), as: viewer.role === 'staff' ? 'staff' : 'family' }); role = who.role === 'staff' ? 'staff' : who.role === 'family' ? (who.students.some(s => s.relation === 'parent') ? 'parent' : 'student') : 'unknown'; }
      await logActivity(db, { viewer, role, studentId, action, detail });
      return { ok: true };
    },

    /** עריכת פרטים. body: { viewer, role, student, changes: { שדה: ערך }, photo: dataURL }. הכללים: src/portal-profile.mjs */
    'POST /api/v1/portal/profile': async ({ req, url, body }) => {
      const { viewer } = await caller(req, url, body);
      const access = await allow(viewer, body.student);
      if (!access.settings.show.details) throw fail(403, 'עריכת הפרטים באזור האישי סגורה כרגע');
      const out = await need().profile.save(access, viewer, { changes: body.changes, photo: body.photo, thumb: body.thumb });
      await note(viewer, access, 'edit', { status: out.status, fields: [...out.applied, ...out.pending], rejected: out.rejected.map(r => r.field), flags: out.flags, photo: out.photo });
      return out;
    },

    // round 22: no requests for approval from the portal (docs/decisions.md): POST request and request/cancel are gone (404)

    /** הגדרת ההתראות של ההורה. body: { viewer, role, student, frequency, sendTime, weekday, timezone, channels, whatsappPhone, paper } */
    'POST /api/v1/portal/subscription': async ({ req, url, body }) => {
      const { viewer } = await caller(req, url, body);
      const access = await allow(viewer, body.student);
      const out = await need().notify.set(access, viewer, body);
      await note(viewer, access, 'subscription', { frequency: out.frequency, channels: out.channels });
      return out;
    },
    /** "שלחו לי עכשיו לבדיקה" */
    'POST /api/v1/portal/subscription/test': async ({ req, url, body }) => {
      const { viewer } = await caller(req, url, body);
      const access = await allow(viewer, body.student);
      return need().notify.test(access, viewer);
    },

    /** ההודעות הוצגו (ids), או נסגרו ("הבנתי": dismiss). body: { viewer, role, student, ids, dismiss, session } */
    'POST /api/v1/portal/messages/seen': async ({ req, url, body }) => {
      const { viewer } = await caller(req, url, body);
      const access = await allow(viewer, body.student);
      if (access.relation === 'staff') return { ok: true };                  // תצוגה מקדימה של איש צוות לא נרשמת
      const session = String(body.session ?? '').slice(0, 64) || null;
      // relation: תלמיד רואה רק הודעות שמופנות לתלמיד, וההורה רק מה שמופנה להורים; נרשם רק מה שהוצג לו באמת
      if (body.dismiss != null) return need().messages.dismiss({ id: body.dismiss, studentId: access.id, viewer, relation: access.relation, session });
      return need().messages.markSeen({ ids: body.ids, studentId: access.id, viewer, relation: access.relation, session });
    },

    /** "תצוגה כהורה": הקוד החד פעמי שאיש הצוות קיבל במערכת הרישום מומר לכניסה שלו לאזור האישי. body: { token } */
    'POST /api/v1/portal/preview': async ({ req, body }) => {
      await key(req);
      const token = String(body.token ?? '');
      if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) throw fail(400, 'bad token');
      const row = (await db.query('UPDATE portal_preview_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING user_id, student_id', [sha256(token), now()])).rows[0];
      if (!row) throw fail(410, 'הקישור כבר נוצל או שפג תוקפו');
      const me = await loadPrincipal(db, row.user_id);
      if (!me?.email) throw fail(403, 'אין הרשאה');
      if (!(await portalSettings(db)).login.staff) throw fail(403, 'כניסת הצוות לאזור האישי כבויה בהגדרות');
      const s = row.student_id ? (await db.query('SELECT id, group_id, ARRAY(SELECT class_id FROM class_members m WHERE m.student_id = students.id) AS class_ids FROM students WHERE id = $1 AND deleted_at IS NULL', [row.student_id])).rows[0] : null;
      if (row.student_id && (!s || !canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.class_ids ?? [] }))) throw fail(403, 'אין הרשאה');
      await logActivity(db, { viewer: { kind: 'email', value: normalizeEmail(me.email) }, role: 'staff', studentId: row.student_id, action: 'login', detail: { method: 'preview' } });
      return { email: normalizeEmail(me.email), name: me.name, student: row.student_id ?? null };
    },
  };
  return routes;
}
