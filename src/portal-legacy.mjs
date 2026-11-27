// מעבר חד פעמי מהאזור האישי הישן (שנבנה מול דעתא): החסימות שהוגדרו בו, עריכות שנשמרו רק בו, תמונות שיש רק בו,
// ואנשי צוות שהיה להם חשבון רק בו. הטבלאות הישנות שלו יושבות באותו מסד (סכמה public), כמו portal_documents, ולכן אפשר
// לקרוא אותן מכאן. קריאה בלבד מהן. אחרי שהכל יובא ונבדק, אין בזה עוד צורך.
//
// הכללים של האזור האישי הישן, כפי שהם בקוד שלו (git, commit 363c3dc):
// - חסימה עם student = '*' היא חסימה של הכתובת בכל התיקים ("חסומה בכל מקום"). כאן אין חסימה כזו, ולכן היא נכנסת כחסימה
//   של הכתובת בכל תיק שהיא שייכת אליו היום.
// - "משפחות חסומות" (PORTAL_FAMILY_RESTRICTED_IDS בהגדרות השרת שלו) השאירו בחוץ רק את ההורים; התלמיד עצמו נכנס.
// - עריכה של הורה הוצגה שם מיד. ההחלטות: keep = הצוות השאיר אותה באזור האישי בלבד (לא נכתבה בדעתא), approve = נכתבה בדעתא,
//   revert / revert-synced / profile-reverted = בוטלה, pending או בלי החלטה = אף אחד לא בדק. רק keep נתן גישה לכתובת מייל חדשה.
// - task 4.7 (2026-11-25): every edit there also has actor (who made it: an e-mail, or "sms:+1XXXXXXXXXX:<student>" for a sign-in
//   with a code by SMS) and created (when, as ISO text); a decision has its actor (the staff member) and created. The report and the
//   import read them too, and say who the actor is by the student's card (classifyActor). Still only read.
import { audit } from './store.mjs';
import { normalizeEmail, phoneKey } from './portal-core.mjs';
import { imageSize, EDIT_FIELDS, LEGACY_DECISION_TEXT as DECISION_TEXT } from './portal-profile.mjs';
import { portalSettings, savePortalSettings, alumniGroups } from './portal-settings.mjs';
import { sameEmail, samePhone, sameAsStudentFor, EDITOR_ROLE_TEXT } from '../public/contact-checks.mjs';
import { hebrewDateTime } from '../public/hebrew.mjs';

const exists = async (db, table) => { try { return !!(await db.query('SELECT to_regclass($1) AS t', [`public.${table}`])).rows[0]?.t; } catch { return false; } };
const columns = async (db, table) => new Set((await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table])).rows.map(r => r.column_name));

/** השדות של האזור האישי הישן ← השדות כאן */
const OLD_FIELD = { fatherName: 'father', motherName: 'mother', fatherEmail: 'fatherEmail', motherEmail: 'motherEmail', studentEmail: 'email', fatherPhone: 'fatherPhone', motherPhone: 'motherPhone',
  parentsExtraPhone: 'parentsPhoneAlt', usPhone: 'phone', extraPhone: 'phoneAlt', birth: 'birthDate' };
/** שדות שאי אפשר להעביר כמו שהם (צורה אחרת, או שאין להם מקום כאן): נמנים בדוח, כדי שאפשר יהיה לבדוק אותם ביד */
const NOT_CARRIED = { address: 'כתובת (נשמרה שם בשורה אחת, וכאן היא ארבעה שדות)', hebrewBirth: 'תאריך לידה עברי', hebrewBirthYear: 'שנת לידה עברית', priorYeshiva: 'ישיבה קודמת', dorm: 'פנימייה', room: 'חדר' };
const LOGIN_FIELDS = new Set(['fatherEmail', 'motherEmail', 'email']);
const CANCELLED = new Set(['revert', 'revert-synced', 'profile-reverted']);
const LABEL = Object.fromEntries(EDIT_FIELDS.map(f => [f.key, f.label]));
const COLUMN = Object.fromEntries(EDIT_FIELDS.map(f => [f.key, f]));
const MODE_TEXT = { access: 'כניסה', edit: 'עריכה' };
const NOTE = 'יובא מהאזור האישי הישן';
const PHOTO_MAX = 3_000_000;
export { alumniGroups };

/** סוג התמונה לפי הבתים הראשונים: JPEG, PNG או WebP. אחרת null. */
function photoType(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const isoOf = v => { if (v == null || v === '') return null; const d = v instanceof Date ? v : new Date(String(v)); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

/**
 * The old portal's actor: { kind: 'email' | 'phone' | 'other', value }, or null when it was not recorded.
 * "sms:+1XXXXXXXXXX:<student>" is a sign-in with a code by SMS to the student's phone; anything else with "@" is an e-mail.
 */
export function parseActor(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const sms = /^sms:(\+?\d{7,15})(?::.*)?$/i.exec(t);
  if (sms) return { kind: 'phone', value: sms[1] };
  if (t.includes('@')) return { kind: 'email', value: normalizeEmail(t) };
  if (/^\+?[\d\s().-]{7,20}$/.test(t) && phoneKey(t).length >= 7) return { kind: 'phone', value: t };
  return { kind: 'other', value: t.slice(0, 80) };
}

/**
 * Who the actor is, by the student's card as it is now: father / mother (an address or a phone of the family), parent (the parents'
 * extra phone), student (his own address or phone), staff (an active user of the system, by any of his addresses and phones), and
 * unknown otherwise. A parent comes before the student, as at sign-in (src/portal-core.mjs). matches: all of them, so that a detail
 * the parent and the student share shows as both.
 * @param {{ kind: string, value: string }|null} actor
 * @param {{ student: any, families?: any[], staff: { emails: Set<string>, phones: string[] } }} card the rows of students and families
 */
export function classifyActor(actor, { student, families = [], staff }) {
  if (!actor || actor.kind === 'other') return { role: 'unknown', matches: [] };
  const eq = actor.kind === 'email' ? v => sameEmail(v, actor.value) : v => samePhone(v, actor.value);
  const m = [];
  for (const f of families) {
    if (eq(actor.kind === 'email' ? f.father_email : f.father_phone)) m.push('father');
    if (eq(actor.kind === 'email' ? f.mother_email : f.mother_phone)) m.push('mother');
    if (actor.kind === 'phone' && eq(f.parents_phone_alt)) m.push('parent');
  }
  if (student && (actor.kind === 'email' ? eq(student.email) : eq(student.phone) || eq(student.phone_alt))) m.push('student');
  if (actor.kind === 'email' ? staff?.emails.has(normalizeEmail(actor.value)) : (staff?.phones ?? []).some(p => samePhone(p, actor.value))) m.push('staff');
  const matches = [...new Set(m)];
  return { role: matches[0] ?? 'unknown', matches };
}
/** a family row in the shape of public/contact-checks.mjs */
const famShape = f => ({ fatherEmail: f?.father_email, motherEmail: f?.mother_email, fatherPhone: f?.father_phone, motherPhone: f?.mother_phone, parentsPhoneAlt: f?.parents_phone_alt });

/** ערך להשוואה: מייל באותיות קטנות, טלפון בספרות בלבד, תאריך כיום, וטקסט בלי רווחים כפולים */
function comparable(field, v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const t = String(v).replace(/\s+/g, ' ').trim();
  if (/email$/i.test(field) || field === 'email') return normalizeEmail(t);
  if (/phone/i.test(field)) return phoneKey(t);
  if (field === 'birthDate') return t.slice(0, 10);
  return t;
}

export function portalLegacy({ db }) {
  const name = s => `${s.first_name} ${s.last_name}`;
  async function students() { return new Map((await db.query('SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.phone_alt, s.birth_date FROM students s WHERE s.deleted_at IS NULL')).rows.map(s => [s.id, s])); }
  async function families() {
    const map = new Map();
    for (const f of (await db.query('SELECT sf.student_id, f.father_name, f.mother_name, f.father_email, f.mother_email, f.father_phone, f.mother_phone, f.parents_phone_alt FROM student_families sf JOIN families f ON f.id = sf.family_id')).rows) {
      if (!map.has(f.student_id)) map.set(f.student_id, []);
      map.get(f.student_id).push(f);
    }
    return map;
  }
  /** כתובת (מייל או טלפון) ← התלמידים שהיא נכנסת לתיק שלהם */
  function owners(studentRows, fams) {
    const map = new Map();
    const add = (key, id) => { if (!key) return; if (!map.has(key)) map.set(key, new Set()); map.get(key).add(id); };
    for (const s of studentRows.values()) {
      add(normalizeEmail(s.email), s.id);
      if (s.phone) add(phoneKey(s.phone), s.id);
      for (const f of fams.get(s.id) ?? []) { add(normalizeEmail(f.father_email), s.id); add(normalizeEmail(f.mother_email), s.id); }
    }
    return map;
  }
  const viewerOf = raw => { const t = String(raw ?? '').trim(); return t.includes('@') ? normalizeEmail(t) : phoneKey(t); };
  /** the addresses and phones of the active users of the system (an actor that is one of them is "staff") */
  async function staffContacts() {
    const rows = (await db.query('SELECT email, extra_emails, phone, extra_phones FROM users WHERE is_active AND deleted_at IS NULL')).rows;
    return { emails: new Set(rows.flatMap(u => [u.email, ...(u.extra_emails ?? [])]).map(normalizeEmail).filter(Boolean)), phones: rows.flatMap(u => [u.phone, ...(u.extra_phones ?? [])]).filter(Boolean) };
  }
  /**
   * every edit of the old portal, oldest first, with who made it, when, and the last decision on it (read only). [] without the tables.
   * The columns that came later in the old portal (actor, created, the decision's actor and created) are read only when they exist.
   */
  async function oldChanges() {
    if (!(await exists(db, 'portal_changes')) || !(await exists(db, 'portal_change_decisions'))) return [];
    const cols = await columns(db, 'portal_changes'), dcols = await columns(db, 'portal_change_decisions');
    const col = (set, name, type = 'text') => (set.has(name) ? name : `NULL::${type}`);
    const rows = (await db.query(`SELECT c.id, c.student, c.fields, ${cols.has('approved') ? 'c.approved' : 'NULL::text'} AS approved, ${cols.has('created') ? 'c.created' : 'NULL::text'} AS created,
        ${cols.has('actor') ? 'c.actor' : 'NULL::text'} AS actor, d.decision, d.decided_by, d.decided_at FROM public.portal_changes c
      LEFT JOIN LATERAL (SELECT decision, ${col(dcols, 'actor')} AS decided_by, ${col(dcols, 'created', 'timestamptz')} AS decided_at FROM public.portal_change_decisions WHERE change_id = c.id ORDER BY id DESC LIMIT 1) d ON true
      ORDER BY c.student, c.id`)).rows;
    return rows.map(c => {
      const decision = c.decision ?? (c.approved ? 'approve' : null);
      return { ...c, meta: { changeId: Number(c.id), actor: parseActor(c.actor), at: isoOf(c.created), decision, decidedBy: c.decided_by ? String(c.decided_by).slice(0, 120) : null,
        decidedAt: isoOf(c.decided_at) ?? (!c.decision && c.approved ? isoOf(c.approved) : null) } };
    });
  }
  /** who made it, when and the decision, as the report and the tools show it. contacts: whether the viewer may see addresses. */
  function describe(meta, card, { contacts = true } = {}) {
    const who = classifyActor(meta.actor, card);
    return { changeId: meta.changeId, actor: contacts ? meta.actor?.value ?? null : null, actorKind: meta.actor?.kind ?? null, actorRole: who.role, actorRoleText: EDITOR_ROLE_TEXT[who.role],
      actorMatches: who.matches, at: meta.at, atText: meta.at ? hebrewDateTime(meta.at) : null, decision: meta.decision, decisionText: meta.decision ? DECISION_TEXT[meta.decision] ?? meta.decision : null,
      decidedBy: contacts ? meta.decidedBy : null, decidedAt: meta.decidedAt, decidedAtText: meta.decidedAt ? hebrewDateTime(meta.decidedAt) : null };
  }

  /** החסימות שעוד לא קיימות כאן, ומה לא ייובא (עם הסיבה) */
  async function legacyBlocks(studentRows, fams) {
    const have = new Set((await db.query('SELECT student_id, viewer, mode FROM portal_blocks')).rows.map(b => `${b.student_id}|${b.viewer}|${b.mode}`));
    const byAddress = owners(studentRows, fams);
    const blocks = [], skipped = [];
    const seen = new Set();
    const push = (s, viewer, mode, everywhere = false) => {
      const key = `${s.id}|${viewer}|${mode}`;
      if (have.has(key) || seen.has(key)) return;
      seen.add(key);
      blocks.push({ studentId: s.id, studentName: name(s), viewer, mode, ...(everywhere ? { everywhere: true } : {}) });
    };
    for (const [table, mode] of [['portal_access_blocks', 'access'], ['portal_edit_blocks', 'edit']]) {
      if (!(await exists(db, table))) continue;
      for (const r of (await db.query(`SELECT student, email FROM public.${table}`)).rows) {
        const raw = String(r.email ?? '').trim();
        if (r.student === '*') {
          // חסומה בכל מקום: נכנסת כחסימה של הכתובת בכל תיק שהיא שייכת אליו היום
          const viewer = raw && raw !== 'student-account' ? viewerOf(raw) : '';
          const ids = viewer ? [...(byAddress.get(viewer) ?? [])] : [];
          if (!ids.length) { skipped.push({ viewer: raw || null, mode, modeText: MODE_TEXT[mode], reason: viewer ? 'חסומה בכל מקום, אבל הכתובת אינה רשומה היום בכרטיס של אף תלמיד' : 'חסימה כללית בלי כתובת' }); continue; }
          for (const id of ids) push(studentRows.get(id), viewer, mode, true);
          continue;
        }
        const s = studentRows.get(r.student);
        if (!s) { skipped.push({ studentId: r.student, viewer: raw || null, mode, modeText: MODE_TEXT[mode], reason: 'התלמיד אינו במערכת הרישום' }); continue; }
        // "student-account" = כל החשבונות של התלמיד עצמו (המייל והטלפון שלו)
        const viewers = !raw ? [''] : raw === 'student-account' ? [normalizeEmail(s.email), s.phone ? phoneKey(s.phone) : ''].filter(Boolean) : [viewerOf(raw)];
        for (const viewer of viewers) push(s, viewer, mode);
      }
    }
    return { blocks, skipped };
  }

  /**
   * עריכות שנשמרו באזור האישי הישן ואינן בכרטיס כאן, לפי שדה (הערך האחרון של כל שדה), ושדות שאי אפשר להעביר.
   * task 4.7: every edit also says who made it there (by the card), when, the last decision there, and sameAsStudent (a parent's
   * e-mail or phone that is the student's own). contacts: false hides the addresses (the actor, who decided).
   */
  async function legacyEdits(studentRows, fams, { contacts = true, staff = null, rows = null } = {}) {
    const edits = [], notCarried = new Map();
    rows ??= await oldChanges();
    if (!rows.length) return { edits, notCarried: [] };
    staff ??= await staffContacts();
    const state = new Map();                                    // תלמיד ← שדה ישן ← { value, kind, meta }
    for (const c of rows) {
      if (!state.has(c.student)) state.set(c.student, new Map());
      const fields = state.get(c.student);
      for (const [key, value] of Object.entries(c.fields && typeof c.fields === 'object' ? c.fields : {})) {
        if (CANCELLED.has(c.decision)) { fields.delete(key); continue; }
        const kind = c.decision === 'keep' ? 'keep' : c.decision === 'approve' || (!c.decision && c.approved) ? 'approved' : 'unreviewed';
        // עריכה שנכתבה בדעתא הגיעה לכאן בסנכרון; רק כתובת כניסה שאושרה ואינה בכרטיס עדיין מעניינת
        if (kind === 'approved' && !LOGIN_FIELDS.has(OLD_FIELD[key])) { fields.delete(key); continue; }
        fields.set(key, { value: value == null ? '' : String(value), kind, meta: c.meta });
      }
    }
    for (const [sid, fields] of state) {
      const s = studentRows.get(sid);
      if (!s) continue;
      const card = { student: s, families: fams.get(s.id) ?? [], staff };
      for (const [key, { value, kind, meta }] of fields) {
        const field = OLD_FIELD[key];
        if (!value.trim()) continue;
        if (!field) {
          const label = NOT_CARRIED[key] ?? key;
          if (!notCarried.has(label)) notCarried.set(label, []);
          notCarried.get(label).push(name(s));
          continue;
        }
        const def = COLUMN[field];
        const inCard = def.part === 'student' ? [s[def.column]] : (fams.get(s.id) ?? []).map(f => f[def.column]);
        if (inCard.some(v => comparable(field, v) && comparable(field, v) === comparable(field, value))) continue;     // כבר בכרטיס
        const same = sameAsStudentFor(field, value.trim(), { email: s.email, phone: s.phone, phoneAlt: s.phone_alt }, famShape(card.families[0]));
        edits.push({ studentId: s.id, studentName: name(s), field, label: LABEL[field], value: value.trim().slice(0, 200), reviewed: kind !== 'unreviewed', login: LOGIN_FIELDS.has(field),
          current: inCard.find(v => v != null && String(v).trim()) ?? null, ...describe(meta, card, { contacts }), ...(same ? { sameAsStudent: same } : {}) });
      }
    }
    return { edits, notCarried: [...notCarried].map(([label, names]) => ({ label, count: names.length, names: names.slice(0, 20) })) };
  }

  /**
   * Edits imported from the old portal before migration 057 have no "who and when": each of their fields is matched now to the
   * edit of the old portal it came from (the newest one of that student that wrote this value there and was not cancelled), and the
   * row gets its roles and its legacy details. Runs once per row (a row that matches nothing gets "unknown"); the old tables are only
   * read. Called before the tab "עריכות פרטים" and the report are read. Returns how many rows were completed.
   */
  async function completeImported() {
    const open = (await db.query("SELECT id, student_id, changes FROM portal_edits WHERE viewer_kind = 'legacy' AND cardinality(actor_roles) = 0 ORDER BY id")).rows;
    if (!open.length) return 0;
    const rows = await oldChanges();
    const studentRows = rows.length ? await students() : new Map();
    const fams = rows.length ? await families() : new Map();
    const staff = rows.length ? await staffContacts() : null;
    const ourKey = key => OLD_FIELD[key] ?? key;
    for (const e of open) {
      const s = studentRows.get(e.student_id);
      const card = { student: s, families: fams.get(e.student_id) ?? [], staff };
      const found = {};
      for (const [field, c] of Object.entries(e.changes ?? {})) {
        const hit = rows.filter(r => r.student === e.student_id && !CANCELLED.has(r.decision)).reverse()
          .find(r => Object.entries(r.fields && typeof r.fields === 'object' ? r.fields : {}).some(([k, v]) => ourKey(k) === field && comparable(field, v) && comparable(field, v) === comparable(field, c?.to)));
        if (hit) found[field] = hit.meta;
      }
      const metas = Object.values(found);
      const store = m => ({ changeId: m.changeId, actor: m.actor?.value ?? null, actorKind: m.actor?.kind ?? null, at: m.at, decision: m.decision, decidedBy: m.decidedBy, decidedAt: m.decidedAt });
      const roles = [...new Set(metas.map(m => classifyActor(m.actor, card).role))];
      const ids = new Set(metas.map(m => m.changeId));
      const latest = metas.sort((a, b) => b.changeId - a.changeId)[0];
      const legacy = latest ? { ...store(latest), ...(ids.size > 1 ? { fields: Object.fromEntries(Object.entries(found).map(([k, m]) => [k, { ...store(m), role: classifyActor(m.actor, card).role }])) } : {}) } : null;
      await db.query('UPDATE portal_edits SET actor_roles = $2, legacy = $3 WHERE id = $1 AND cardinality(actor_roles) = 0', [e.id, roles.length ? roles : ['unknown'], legacy ? JSON.stringify(legacy) : null]);
    }
    return open.length;
  }

  /** תמונות שיש רק באזור האישי הישן: תלמיד ← { source, id, size }. עדכון של הורה (שלא בוטל) קודם לתמונה הכללית. */
  async function legacyPhotos() {
    const out = new Map();
    if (await exists(db, 'portal_photos')) for (const r of (await db.query('SELECT student, octet_length(photo) AS n FROM public.portal_photos')).rows) out.set(r.student, { source: 'photos', size: Number(r.n) });
    if (await exists(db, 'portal_changes') && await exists(db, 'portal_change_decisions') && (await columns(db, 'portal_changes')).has('photo')) {
      const rows = (await db.query(`SELECT DISTINCT ON (c.student) c.student, c.id, octet_length(c.photo) AS n FROM public.portal_changes c
        LEFT JOIN LATERAL (SELECT decision FROM public.portal_change_decisions WHERE change_id = c.id ORDER BY id DESC LIMIT 1) d ON true
        WHERE c.photo IS NOT NULL AND COALESCE(d.decision, 'pending') NOT IN ('revert', 'profile-reverted') ORDER BY c.student, c.id DESC`)).rows;
      for (const r of rows) out.set(r.student, { source: 'change', id: Number(r.id), size: Number(r.n) });
    }
    return out;
  }

  /** מה יש באזור האישי הישן שעוד לא עבר לכאן. contacts: false = בלי הכתובות של מי שערך ושל מי שהחליט (למי שאינו רואה פרטי קשר). */
  async function report({ contacts = true } = {}) {
    const found = (await Promise.all(['portal_access_blocks', 'portal_changes', 'portal_photos', 'portal_staff_accounts'].map(t => exists(db, t)))).some(Boolean);
    const studentRows = await students();
    const fams = await families();
    const { blocks, skipped } = await legacyBlocks(studentRows, fams);
    const { edits, notCarried } = await legacyEdits(studentRows, fams, { contacts });
    const photos = await legacyPhotos();
    const hasPhoto = new Set((await db.query('SELECT student_id FROM student_photos')).rows.map(r => r.student_id));
    const photoMissing = [...photos.keys()].filter(id => studentRows.has(id) && !hasPhoto.has(id));
    let staff = [];
    if (await exists(db, 'portal_staff_accounts')) {
      const emails = (await db.query('SELECT email FROM public.portal_staff_accounts WHERE enabled')).rows.map(r => normalizeEmail(r.email)).filter(Boolean);
      const users = (await db.query('SELECT lower(email) AS email, extra_emails FROM users WHERE is_active AND deleted_at IS NULL')).rows;
      const known = new Set(users.flatMap(u => [u.email, ...(u.extra_emails ?? []).map(normalizeEmail)]).filter(Boolean));
      staff = emails.filter(e => !known.has(e));
    }
    const imported = Number((await db.query("SELECT count(DISTINCT student_id)::int AS n FROM portal_edits WHERE viewer_kind = 'legacy'")).rows[0].n);
    const off = new Set((await portalSettings(db)).login.parentsOffGroups);
    return { found, blocks, skipped, edits, notCarried, editsImported: imported,
      parentsOffGroups: (await alumniGroups(db)).map(g => ({ ...g, already: off.has(g.id) })),
      photos: { missing: photoMissing.length, names: photoMissing.slice(0, 30).map(id => name(studentRows.get(id))), alreadyHere: [...photos.keys()].filter(id => hasPhoto.has(id)).length },
      staff };
  }

  /**
   * ייבוא החסימות. extraIds: מזהי התלמידים שברשימת "משפחות חסומות" של האזור האישי הישן: נחסמת הכניסה של ההורים שלהם
   * (המיילים של האב והאם שבכרטיס), לא של התלמיד עצמו, כמו שם.
   */
  async function importBlocks(me, { extraIds = [] } = {}) {
    const studentRows = await students();
    const fams = await families();
    const { blocks } = await legacyBlocks(studentRows, fams);
    const ids = [...new Set((Array.isArray(extraIds) ? extraIds : String(extraIds).split(/[\s,;]+/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 500);
    const unknownIds = ids.filter(id => !studentRows.has(id));
    const rows = blocks.map(b => [b.studentId, b.viewer, b.mode]);
    const noParents = [];
    for (const id of ids.filter(x => studentRows.has(x))) {
      const parents = [...new Set((fams.get(id) ?? []).flatMap(f => [normalizeEmail(f.father_email), normalizeEmail(f.mother_email)]).filter(Boolean))];
      if (!parents.length) noParents.push(id);
      for (const viewer of parents) rows.push([id, viewer, 'access']);
    }
    let added = 0;
    for (const [studentId, viewer, mode] of rows) {
      added += (await db.query('INSERT INTO portal_blocks (student_id, viewer, mode, note, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (student_id, viewer, mode) DO NOTHING RETURNING id', [studentId, viewer, mode, NOTE, me.id])).rows.length;
    }
    // כמו באזור האישי הישן: ההורים של "בוגרי קבוצה" לא נכנסים (התלמיד עצמו נכנס). אפשר לשנות במסך, קבוצה קבוצה.
    const groups = await alumniGroups(db);
    const before = (await portalSettings(db)).login.parentsOffGroups;
    const groupsAdded = groups.filter(g => !before.includes(g.id));
    if (groupsAdded.length) await savePortalSettings(db, me, { login: { parentsOffGroups: [...before, ...groupsAdded.map(g => g.id)] } });
    await audit(db, { userId: me.id, action: 'portal.legacy_import', entity: 'settings', entityId: 'portal', after: { added, unknownIds: unknownIds.length, restricted: ids.length - unknownIds.length, parentsOffGroups: groupsAdded.length } });
    return { ok: true, added, unknownIds, noParents: noParents.map(id => name(studentRows.get(id))), parentsOffGroups: groupsAdded.map(g => g.name) };
  }

  /**
   * ייבוא העריכות: כל עריכה שנשמרה באזור האישי הישן ואינה בכרטיס נכנסת כעריכה שממתינה לאישור, בשם "האזור האישי הישן"
   * (בלשונית "עריכות פרטים"). תלמיד שכבר יובאו לו עריכות לא מיובא שוב.
   * task 4.7: one edit here for each edit there (so one person, one time and one decision each, and each is approved on its own),
   * with who made it (by the card), when, and the last decision there.
   * profile: המודול של העריכות (src/portal-profile.mjs, addLegacyEdit).
   */
  async function importEdits(me, profile) {
    const studentRows = await students();
    const { edits } = await legacyEdits(studentRows, await families());
    const done = new Set((await db.query("SELECT DISTINCT student_id FROM portal_edits WHERE viewer_kind = 'legacy'")).rows.map(r => r.student_id));
    const groups = new Map();
    for (const e of edits) {
      if (done.has(e.studentId)) continue;
      const key = `${e.studentId}|${e.changeId}`;
      if (!groups.has(key)) {
        groups.set(key, { studentId: e.studentId, studentName: e.studentName, reviewed: e.reviewed, changes: {}, roles: [e.actorRole],
          legacy: { changeId: e.changeId, actor: e.actor, actorKind: e.actorKind, at: e.at, decision: e.decision, decidedBy: e.decidedBy, decidedAt: e.decidedAt } });
      }
      groups.get(key).changes[e.field] = e.value;
    }
    let added = 0, fields = 0;
    const rejected = [];
    for (const g of groups.values()) {
      const r = await profile.addLegacyEdit({ studentId: g.studentId, changes: g.changes, reviewed: g.reviewed, roles: g.roles, legacy: g.legacy });
      if (r.editId) { added++; fields += r.fields.length; }
      for (const x of r.rejected) rejected.push({ studentName: g.studentName, field: LABEL[x.field] ?? x.field, reason: x.reason });
    }
    await audit(db, { userId: me.id, action: 'portal.legacy_import', entity: 'settings', entityId: 'portal', after: { edits: added, fields, rejected: rejected.length } });
    return { ok: true, added, fields, rejected, skippedStudents: [...new Set(edits.filter(e => done.has(e.studentId)).map(e => e.studentId))].length };
  }

  /** ייבוא התמונות: רק לתלמיד שאין לו תמונה כאן, ורק קובץ שהוא באמת JPEG, PNG או WebP. בלי תמונה מוקטנת (אין כאן כלי להקטנה). */
  async function importPhotos(me) {
    const studentRows = await students();
    const photos = await legacyPhotos();
    const hasPhoto = new Set((await db.query('SELECT student_id FROM student_photos')).rows.map(r => r.student_id));
    let added = 0;
    const skipped = [];
    for (const [sid, p] of photos) {
      if (!studentRows.has(sid) || hasPhoto.has(sid)) continue;
      if (p.size > PHOTO_MAX) { skipped.push({ studentName: name(studentRows.get(sid)), reason: 'הקובץ גדול מדי' }); continue; }
      const row = p.source === 'change' ? (await db.query('SELECT photo FROM public.portal_changes WHERE id = $1', [p.id])).rows[0] : (await db.query('SELECT photo FROM public.portal_photos WHERE student = $1', [sid])).rows[0];
      const bytes = row?.photo ? Buffer.from(row.photo) : null;
      const mime = bytes ? photoType(bytes) : null;
      if (!mime || !imageSize(mime, bytes)) { skipped.push({ studentName: name(studentRows.get(sid)), reason: 'הקובץ אינו תמונה תקינה' }); continue; }
      added += (await db.query("INSERT INTO student_photos (student_id, mime, bytes, thumb, updated_by) VALUES ($1,$2,$3,NULL,'portal:legacy') ON CONFLICT (student_id) DO NOTHING RETURNING student_id", [sid, mime, bytes])).rows.length;
    }
    await audit(db, { userId: me.id, action: 'portal.legacy_import', entity: 'settings', entityId: 'portal', after: { photos: added, skipped: skipped.length } });
    return { ok: true, added, skipped };
  }

  return { report, importBlocks, importEdits, importPhotos, completeImported };
}
