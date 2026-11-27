// Contact details on a student's card that look wrong, for the staff only (HANDOFF-web, task 6.10, 2026-11-25): a parent's
// e-mail or phone that is the student's own. "The same" is also the same address in other letters (Abc@ and abc@), and the same
// phone written another way (+1-718-555-0101, 7185550101, 1 (718) 555-0101). Never sent to the portal or to /api/v1: only the
// staff's screens (the card, the form, the students list, "עריכות פרטים"), the advanced filter, and the AI assistant use it.
// Shared by the server and the browser. Also the names of who made an edit in the portal (EDITOR_ROLES).
import { intlPhone } from './phones.mjs';

export const emailKey = v => String(v ?? '').trim().toLowerCase();
/** digits to compare, as everywhere in the system (src/portal-core.mjs, phoneKey): an American number without its leading 1 */
const digitsKey = v => { const d = String(v ?? '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('1') ? d.slice(1) : d; };
export const sameEmail = (a, b) => !!emailKey(a) && emailKey(a) === emailKey(b);
/** the same phone: the same number in the international form when both are understood, or else the same digits */
export function samePhone(a, b) {
  const x = intlPhone(a), y = intlPhone(b);
  if (x && y) return x === y;
  const d = digitsKey(a);
  return d.length >= 7 && d === digitsKey(b);
}

/** the parents' contact fields: key, label, kind */
export const PARENT_CONTACT = [
  ['fatherEmail', 'מייל האב', 'email'], ['motherEmail', 'מייל האם', 'email'],
  ['fatherPhone', 'טלפון האב', 'phone'], ['motherPhone', 'טלפון האם', 'phone'], ['parentsPhoneAlt', 'טלפון נוסף של ההורים', 'phone'],
];
/** the student's own contact fields: key ← [kind, the words after "זהה"] */
const STUDENT_CONTACT = { email: ['email', 'למייל של התלמיד'], phone: ['phone', 'לטלפון של התלמיד'], phoneAlt: ['phone', 'לפלאפון הנוסף של התלמיד'] };

/**
 * The parent fields that hold the student's own e-mail or phone.
 * @param {{ email?: string|null, phone?: string|null, phoneAlt?: string|null }} student
 * @param {{ fatherEmail?: string|null, motherEmail?: string|null, fatherPhone?: string|null, motherPhone?: string|null, parentsPhoneAlt?: string|null }} family
 * @returns {{ field: string, label: string, text: string }[]} e.g. { field: 'fatherPhone', label: 'טלפון האב', text: 'זהה לטלפון של התלמיד' }
 */
export function parentSameAsStudent(student = {}, family = {}) {
  const out = [];
  for (const [field, label, kind] of PARENT_CONTACT) {
    const v = family?.[field];
    if (!v) continue;
    const hit = Object.entries(STUDENT_CONTACT).find(([key, [k]]) => k === kind && (kind === 'email' ? sameEmail(v, student?.[key]) : samePhone(v, student?.[key])));
    if (hit) out.push({ field, label, text: `זהה ${hit[1][1]}` });
  }
  return out;
}

/**
 * An edit that writes value into field: the warning when it makes a parent's e-mail or phone the student's own, or the student's
 * own the same as a parent's. null when it does not.
 */
export function sameAsStudentFor(field, value, student = {}, family = {}) {
  if (!value) return null;
  if (PARENT_CONTACT.some(([key]) => key === field)) return parentSameAsStudent(student, { [field]: value })[0]?.text ?? null;
  if (STUDENT_CONTACT[field]) { const hit = parentSameAsStudent({ [field]: value }, family)[0]; return hit ? `זהה ל${hit.label}` : null; }
  return null;
}

/** Who made an edit in the portal, by the student's card: the filter of the tab "עריכות פרטים", in this order */
export const EDITOR_ROLES = [['student', 'תלמיד'], ['father', 'אב'], ['mother', 'אם'], ['parent', 'הורה'], ['staff', 'צוות'], ['unknown', 'לא ידוע']];
export const EDITOR_ROLE_TEXT = Object.fromEntries(EDITOR_ROLES);
