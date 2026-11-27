// הליבה של האזור האישי: מי המבקש (הורה, תלמיד או איש צוות), אילו תלמידים הוא רשאי לראות, מה חסום לו, ויומן הפעילות.
// כל בדיקת הרשאה של האזור האישי נעשית כאן, במערכת הרישום, ולא באזור האישי עצמו: גם אם תהיה שם טעות, הורה מקבל רק את הילדים שלו.
import { loadPrincipal } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { localDate } from './schedule.mjs';
import { portalSettings, viewerKey } from './portal-settings.mjs';
import { fullFirstName } from './names.mjs';
import { intlPhone } from './phones.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
// מי נכנס: תלמיד פעיל או בתקופת ניסיון, והוריו. מי שעזב או נמחק: לעולם לא.
// Suspended (task 4.4, R1): never, a fixed rule (login.suspended is fixed off and not read here). The reason stays 'suspended'
// inside, for the staff's log; the portal is told 'unknown', exactly as for an address that is not on any card (src/portal-api.mjs).
const FAMILY_STATUSES = new Set(['active', 'trial']);
const idSet = value => new Set((Array.isArray(value) ? value : []).map(String));
export const RELATION_LABEL = { father: 'אבי התלמיד', mother: 'אם התלמיד', parent: 'הורה', student: 'התלמיד', staff: 'איש צוות' };

export const normalizeEmail = v => String(v ?? '').trim().toLowerCase();
/** טלפון להשוואה: ספרות בלבד, ומספר אמריקאי בלי הקידומת 1 */
export function phoneKey(v) {
  const digits = String(v ?? '').replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}
/**
 * Round 22: one form for comparing a number with the card (E.164), however either side was written: an Israeli number as
 * 05X-XXX-XXXX or +9725XXXXXXXX, an American one with or without the 1, a foreign one with or without the +. '' when it is not a
 * number. Only for comparing: what is saved, and the viewer's own key (phoneKey, by which his log and settings are kept), stay.
 */
export const comparablePhone = v => { const t = String(v ?? '').trim(); if (!t) return ''; return intlPhone(t) ?? intlPhone(`+${t.replace(/\D/g, '')}`) ?? ''; };
/** the numbers in one field of the card: a field may hold a few, separated by "; " (or a comma, or a new line); a part with fewer than 7 digits is not a number */
export const phonesIn = stored => String(stored ?? '').split(/[;,\n]+/).map(x => x.trim()).filter(x => x.replace(/\D/g, '').length >= 7);
/**
 * Round 22: the number the viewer typed. e164: as he meant it (with + or 00: exactly that number; without: a local American or
 * Israeli number, null otherwise). digitsOk: the old comparison of digits only, kept for a number typed locally and only with the
 * digits its country has (10 for the US; 0 and 8-9 digits, or 972 and 8-9 digits, for Israel). A foreign number counts only by
 * its full E.164, so "+47 922 34 567" never reads as the American +1-479-223-4567. A viewer from an older caller, without e164
 * (a key saved after an earlier sign-in, e.g. a pending request), is read from its digits (comparablePhone) as typed locally.
 */
function typedPhone(viewer) {
  const given = viewer.e164 !== undefined;
  const e164 = (given ? viewer.e164 : comparablePhone(viewer.value)) || null;
  const local = given ? viewer.local !== false : true;
  const v = String(viewer.value ?? '');
  const digitsOk = local && !!e164 && (e164.startsWith('+1') ? /^\d{10}$/.test(v) : e164.startsWith('+972') ? /^(0\d{8,9}|972\d{8,9})$/.test(v) : false);
  return { e164, digitsOk };
}
/** the number of the card's field (one of its numbers) that is the viewer's, or null */
export function phoneMatcher(viewer) {
  const typed = typedPhone(viewer);
  // the digits alone never against a number the card holds as foreign (a + or 00 with a code that is not 1 or 972): "479-223-4567"
  // typed without + is not the card's "+47 922 34 567"
  const foreign = one => { const t = one.trim(); if (!t.startsWith('+') && !t.startsWith('00')) return false; const e = intlPhone(t); return !!e && !e.startsWith('+1') && !e.startsWith('+972'); };
  return stored => (stored ? phonesIn(stored).find(one => (!!typed.e164 && comparablePhone(one) === typed.e164) || (typed.digitsOk && !foreign(one) && phoneKey(one) === viewer.value)) ?? null : null);
}
/** every key a number may be saved under in the blocks, the pilot list and "who enters while closed" (viewerKey), or in the log (phoneKey) */
export const keysOfNumber = one => [...new Set([phoneKey(one), viewerKey(one), comparablePhone(one) ? viewerKey(comparablePhone(one)) : null].filter(Boolean))];
/** the keys the viewer is known by: what he typed, and for a phone the key of its E.164 */
function viewerKeys(viewer) {
  if (viewer.kind !== 'phone') return [viewer.value];
  const { e164 } = typedPhone(viewer);
  return [...new Set([viewer.value, e164 ? viewerKey(e164) : null].filter(Boolean))];
}

/** המבקש מתוך הערכים שהאזור האישי שלח: { kind: 'email'|'phone', value, role: 'family'|'staff' } */
export function parseViewerValues(rawViewer, rawRole) {
  const raw = String(rawViewer ?? '').trim();
  const role = rawRole ?? 'family';
  if (!['family', 'staff'].includes(role)) throw fail(400, 'bad role');
  if (!raw || raw.length > 254) throw fail(400, 'missing viewer');
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return { kind: 'email', value: normalizeEmail(raw), role };
  // round 22: e164 and local keep what the digits alone lose (a + means a country code; see typedPhone)
  if (role === 'family' && /^\+?[\d\s().-]{7,20}$/.test(raw) && phoneKey(raw).length >= 7) return { kind: 'phone', value: phoneKey(raw), role, e164: intlPhone(raw) ?? null, local: !raw.startsWith('+') && !raw.startsWith('00') };
  throw fail(400, 'bad viewer');
}

/**
 * התלמידים שהמבקש רשאי לראות כבן משפחה. כל פרט קשר שרשום בכרטיס פותח כניסה לבעליו (R19):
 * - התלמיד: המייל שלו, הטלפון שלו, והטלפון הנוסף שלו (phone_alt);
 * - ההורים: המייל של האב ושל האם, ובסמס הטלפון של האב ושל האם (login.parentPhones), והטלפון הנוסף של ההורים
 *   (parents_phone_alt, נכנס כ"הורה" בלי אב או אם).
 * הטלפונים הנוספים נספרים רק כשההגדרה login.extraContacts פעילה. מיילים נוספים אין במסד. כניסה בסמס בכלל: login.sms
 * (resolveViewer). טלפון או מייל ששייכים לכמה אנשים נכנסים לכולם; הורה קודם לתלמיד בכרטיס אחד, כמו במייל.
 * רק תלמידים פעילים או בתקופת ניסיון, שלא עזבו ושלא נמחקו (מושהה: לעולם לא, task 4.4).
 * relation: parent / student. parent: father / mother (מי מההורים; בלי, בטלפון הנוסף של ההורים). familyId: המשפחה
 * שדרכה הוא מקושר. settings: ההגדרות של האזור האישי, אם כבר נקראו (אחרת הן נקראות כאן).
 */
export async function familyStudents(db, viewer, today = localDate(), settings = null) {
  return (await familyLinks(db, viewer, today, settings)).students;
}

/**
 * כמו familyStudents, ועוד שני מונים, כדי שהסיבה ביומן תהיה נכונה כשלא נשאר אף תלמיד:
 * - groupOff: קישורים של הורה שדולגו כי הקבוצה של התלמיד ברשימת login.parentsOffGroups (למשל "בוגרי קבוצה": רק התלמיד
 *   עצמו נכנס), חוץ מתלמיד שברשימת login.parentsAllowedStudents (היתר של הצוות להורים של תלמיד אחד, R5);
 * - suspendedOff: קישורים לתלמיד מושהה (task 4.4: always; R4 had a setting), של התלמיד עצמו ושל הוריו.
 */
export async function familyLinks(db, viewer, today = localDate(), settings = null) {
  const login = (settings ?? await portalSettings(db)).login ?? {};
  const offGroups = idSet(login.parentsOffGroups), allowedStudents = idSet(login.parentsAllowedStudents);
  const extra = login.extraContacts !== false, parentPhones = login.parentPhones !== false;   // both default on
  // round 22: the number the viewer typed against each number in the field (phoneMatcher). hit: the card's number that matched,
  // whose keys a block may be saved under (matched, per student)
  const match = viewer.kind === 'phone' ? phoneMatcher(viewer) : null;
  const matched = new Map();
  let hit = null;
  const samePhone = stored => { const one = match ? match(stored) : null; if (one) hit = one; return !!one; };
  let groupOff = 0, suspendedOff = 0;
  const rows = (await db.query(`SELECT s.id, s.first_name, s.first_name_full, s.last_name, s.email, s.phone, s.phone_alt, s.group_id, s.exit_on::text AS exit_on,
      (SELECT p.status FROM student_status_periods p WHERE p.student_id = s.id AND p.starts_on <= $1 ORDER BY p.starts_on DESC, p.id DESC LIMIT 1) AS status
    FROM students s WHERE s.deleted_at IS NULL AND s.purged_at IS NULL ORDER BY s.last_name, s.first_name, s.id`, [today])).rows;
  const families = (await db.query(`SELECT sf.student_id, f.id, f.father_email, f.mother_email, f.father_phone, f.mother_phone, f.parents_phone_alt
    FROM student_families sf JOIN families f ON f.id = sf.family_id ORDER BY f.id`)).rows;
  const parentsOf = new Map();
  for (const f of families) {
    if (!parentsOf.has(f.student_id)) parentsOf.set(f.student_id, []);
    parentsOf.get(f.student_id).push(f);
  }
  const out = [];
  for (const s of rows) {
    if (s.exit_on && s.exit_on <= today) continue;
    let relation = null, parent = null, familyId = null;
    hit = null;
    // a parent, by an address or a phone on the family's card
    for (const f of parentsOf.get(s.id) ?? []) {
      const who = viewer.kind === 'email'
        ? (normalizeEmail(f.father_email) === viewer.value ? 'father' : normalizeEmail(f.mother_email) === viewer.value ? 'mother' : null)
        : !parentPhones ? null
          : samePhone(f.father_phone) ? 'father' : samePhone(f.mother_phone) ? 'mother' : extra && samePhone(f.parents_phone_alt) ? 'parents' : null;
      if (who) { relation = 'parent'; parent = who === 'parents' ? null : who; familyId = f.id; break; }
    }
    // a parent of a student whose group is closed to parents: not linked through this student, unless staff let them in
    if (relation === 'parent' && s.group_id != null && offGroups.has(String(s.group_id)) && !allowedStudents.has(String(s.id))) {
      relation = null; parent = null; familyId = null; groupOff++; hit = null;
    }
    // the student himself, by his address or a phone of his (one phone on two students: both, R6)
    if (!relation && (viewer.kind === 'email' ? normalizeEmail(s.email) === viewer.value : samePhone(s.phone) || (extra && samePhone(s.phone_alt)))) relation = 'student';
    if (relation && !FAMILY_STATUSES.has(s.status ?? 'active')) {
      if (s.status === 'suspended') suspendedOff++;
      continue;
    }
    if (relation) out.push({ id: s.id, name: [s.first_name_full || fullFirstName(s.first_name ?? ''), s.last_name].filter(Boolean).join(' '), relation, ...(parent ? { parent } : {}), ...(familyId ? { familyId } : {}), groupId: s.group_id, status: s.status ?? 'active' });
    if (relation && hit) matched.set(s.id, keysOfNumber(hit));
  }
  return { students: out, groupOff, suspendedOff, matched };
}

/** איש הצוות שהכתובת שייכת לו (חשבון פעיל במערכת הרישום עם גישה לתיקי תלמידים), או null */
export async function staffPrincipal(db, email) {
  if (!email) return null;
  const u = (await db.query('SELECT id FROM users WHERE is_active AND deleted_at IS NULL AND (lower(email) = $1 OR $1 = ANY(extra_emails)) ORDER BY id LIMIT 1', [email])).rows[0];
  if (!u) return null;
  const p = await loadPrincipal(db, u.id);
  return p && can(p, 'students.view_full') ? p : null;
}

/** החסימות של תלמיד אחד: Map מצב -> קבוצת חשבונות ('' = כל התיק) */
async function blocksOf(db, studentIds) {
  const map = new Map();
  if (!studentIds.length) return map;
  for (const r of (await db.query('SELECT student_id, viewer, mode FROM portal_blocks WHERE student_id = ANY($1::text[])', [studentIds])).rows) {
    const key = `${r.student_id}|${r.mode}`;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(r.viewer);
  }
  return map;
}
/** keys: one key, or a few (round 22: every way the viewer's number may have been saved in the block) */
const isBlocked = (blocks, studentId, mode, keys) => {
  const set = blocks.get(`${studentId}|${mode}`);
  if (!set) return false;
  return set.has('') || (typeof keys === 'string' ? [keys] : [...keys]).some(k => !!k && set.has(k));
};

/**
 * מי המבקש ומה מותר לו עכשיו. משמש את הכניסה (לפני שליחת קוד ואחריה) ואת כל בקשה של האזור האישי.
 * מחזיר { role: 'staff'|'family'|null, reason, staff, students: [...] }. reason כשאין גישה: closed / pilot / unknown / blocked / staff-off,
 * group-off: הורה שכל התלמידים שלו בקבוצות שסגורות להורים (login.parentsOffGroups);
 * suspended: כל התלמידים שהכתובת מקושרת אליהם מושהים. Only for the staff's log: the portal is told 'unknown' (src/portal-api.mjs).
 *
 * as: באיזה אופן המבקש בא.
 *  - 'code' (ברירת המחדל): כניסה עם קוד חד פעמי. איש צוות נכנס כך כצוות רק אם האדמין התיר (login.staffCode); קוד במייל חלש
 *    מהכניסה למערכת הרישום, ולכן בלי ההיתר איש צוות נכנס רק מ"תצוגה כהורה". איש צוות שהוא גם הורה נכנס אז כהורה, כמו כל הורה.
 *  - 'staff': חיבור שנפתח כצוות (מ"תצוגה כהורה", או עם קוד כשהותר).
 *  - 'family': חיבור שנפתח כהורה או כתלמיד. נשאר כזה גם אם הכתובת שייכת גם לאיש צוות.
 */
export async function resolveViewer(db, viewer, { today = localDate(), as = 'code', settings: given = null } = {}) {
  const settings = given ?? await portalSettings(db);
  // round 16: closed (maintenance): nobody enters, staff included. round 21 (the user: "אף אחד לא יכול להיכנס גם לא צוות מלבד מי
  // שנבחר בפירוש"): except whoever is named in settings.closedAllow, who then enters as in an open portal
  // round 22: a number is in a list (or blocked) however it was typed: viewerKeys (and below, the keys of the card's number)
  const keys = viewerKeys(viewer);
  if (settings.open === 'maintenance' && !keys.some(k => settings.closedAllow?.includes(k))) return { role: null, reason: 'maintenance', students: [], settings };
  if (viewer.kind === 'email' && settings.login.staff && as === 'staff') {
    const staff = await staffPrincipal(db, viewer.value);
    if (staff) return { role: 'staff', staff, students: [], settings };
  }
  if (viewer.kind === 'phone' && !settings.login.sms) return { role: null, reason: 'sms-off', students: [], settings };
  const { students: linked, groupOff, suspendedOff, matched } = await familyLinks(db, viewer, today, settings);
  // with a code (round 21: staff may always sign in so): a staff member enters as staff, unless the address is also a parent's
  // or a student's, who then enters as family and sees his own children (as before)
  if (!linked.length && viewer.kind === 'email' && settings.login.staff && as === 'code' && settings.login.staffCode) {
    const staff = await staffPrincipal(db, viewer.value);
    if (staff) return { role: 'staff', staff, students: [], settings };
  }
  // task 4.4: a suspended student counts as if he were not on the card, so a parent who also has a child in a group closed to
  // parents gets that group's answer; 'suspended' only when nothing else is left (the portal is told 'unknown', src/portal-api.mjs)
  if (!linked.length) return { role: null, reason: groupOff ? 'group-off' : suspendedOff ? 'suspended' : 'unknown', students: [], settings };
  if (settings.open === 'closed') return { role: null, reason: 'closed', students: [], settings };
  if (settings.open === 'pilot' && !keys.some(k => settings.pilot.includes(k))) return { role: null, reason: 'pilot', students: [], settings };
  const blocks = await blocksOf(db, linked.map(s => s.id));
  const keysFor = id => [...keys, ...(matched.get(id) ?? [])];
  // round 22: an old block of the removed mode "request" is read here and checked by nothing (no requests for approval)
  const students = linked.filter(s => !isBlocked(blocks, s.id, 'access', keysFor(s.id)))
    .map(s => ({ ...s, canEdit: !isBlocked(blocks, s.id, 'edit', keysFor(s.id)) }));
  if (!students.length) return { role: null, reason: 'blocked', students: [], settings };
  return { role: 'family', students, settings };
}

/**
 * התלמיד, אם המבקש רשאי לראות אותו; אחרת 404 ("לא נמצא"), כך שאי אפשר לדעת אם התלמיד קיים.
 * מחזיר { id, relation: parent|student|staff, parent, familyId, canEdit, staff, settings }.
 */
export async function allowedStudent(db, viewer, id, { today = localDate() } = {}) {
  if (!id || String(id).length > 100) throw fail(404, 'not found');
  const who = await resolveViewer(db, viewer, { today, as: viewer.role === 'staff' ? 'staff' : 'family' });
  if (viewer.role === 'staff') {
    if (who.role !== 'staff') throw fail(404, 'not found');
    const row = (await db.query('SELECT id, group_id, ARRAY(SELECT class_id FROM class_members m WHERE m.student_id = students.id) AS class_ids FROM students WHERE id = $1 AND deleted_at IS NULL AND purged_at IS NULL', [id])).rows[0];
    if (!row || !canAccessStudent(who.staff, { id: row.id, groupId: row.group_id, classIds: row.class_ids ?? [] })) throw fail(404, 'not found');
    // round 22: a staff member fills in details as a parent does; an edit block (on the file, or on his own account) applies to him too
    return { id, relation: 'staff', staff: who.staff, canEdit: can(who.staff, 'students.edit') && !isBlocked(await blocksOf(db, [id]), id, 'edit', viewer.value), settings: who.settings };
  }
  if (who.role !== 'family') throw fail(404, 'not found');
  const s = who.students.find(x => x.id === id);
  if (!s) throw fail(404, 'not found');
  return { ...s, settings: who.settings };
}

/** רישום ביומן הפעילות של האזור האישי. לא מפיל בקשה אם הרישום נכשל. */
export async function logActivity(db, { viewer, role, studentId = null, action, detail = {} }) {
  try {
    await db.query('INSERT INTO portal_activity (viewer, viewer_kind, role, student_id, action, detail) VALUES ($1,$2,$3,$4,$5,$6)',
      [viewer.value, viewer.kind, role ?? 'unknown', studentId, String(action).slice(0, 40), JSON.stringify(detail ?? {})]);
  } catch (error) { console.error('portal activity', error.message); }
}

export { isBlocked, blocksOf };
