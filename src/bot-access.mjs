// מי מהתלמידים רשאי לפנות לבוט (ערוץ התלמידים).
// ארבע שיטות (בהגדרות): רשימה (רק מי שנפתח), סינון (מי שמתאים לסינון המתקדם, וגם מי שנפתח ידנית), כל התלמידים הפעילים,
// ומספר ייחודי: כל תלמיד שהמספר שלו שייך רק לו במערכת (לא לתלמיד אחר ולא להורה) וזהה למספר באיבנט.
// בכל שיטה: חסום = לא עונים לו; תלמיד שעזב או מושהה לא מקבל מענה. כל שינוי נרשם ביומן הגישה עם מי עשה אותו.
// איש קשר באיבנט (כמו selfEvantStatus_ בבוט הישן): הודעה בסמס ממספר שאינו איש קשר פעיל באיבנט (חסר, נמחק, חסום בידי המשתמש
// או בידי מנהל) לא נענית, בכל שיטה (ההגדרה students.access.evantCheck, ברירת מחדל: פעיל). בשיטת "מספר ייחודי" זה תמיד נבדק,
// גם בוואטסאפ. רשימת אנשי הקשר נקראת דרך המחבר של איבנט ונשמרת עשר דקות; מספר שחסר בה נבדק שוב (פעם בדקה לכל היותר),
// כי איש קשר חדש עוד לא ברשימה. כשאין חיבור לאיבנט, או שהרשימה לא נקראה (או ריקה), שאר השיטות לא חוסמות בגלל זה.
import { audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { intlPhone, formatPhone } from './phones.mjs';
import { studentsInScope } from './staff.mjs';
import { matchStudents } from './filters.mjs';
import { createMemoryEvant } from './integrations/evant.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
export const SYSTEM = Object.freeze({ id: 'system', name: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() });
const LIVE = new Set(['active', 'trial']);

/** כמה בעלים יש לכל מספר טלפון במערכת: תלמיד (טלפון או טלפון נוסף) והורים (אב, אם, טלפון נוסף של ההורים). */
async function phoneOwners(db) {
  const owners = new Map();
  const add = (p, key) => { const k = intlPhone(p); if (!k) return; if (!owners.has(k)) owners.set(k, new Set()); owners.get(k).add(key); };
  const rows = (await db.query(`SELECT s.id, s.phone, s.phone_alt, f.id AS family_id, f.father_phone, f.mother_phone, f.parents_phone_alt
    FROM students s LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id WHERE s.deleted_at IS NULL`)).rows;
  for (const r of rows) {
    add(r.phone, `s:${r.id}`); add(r.phone_alt, `s:${r.id}`);
    if (r.family_id) { add(r.father_phone, `f:${r.family_id}:father`); add(r.mother_phone, `f:${r.family_id}:mother`); add(r.parents_phone_alt, `f:${r.family_id}:parents`); }
  }
  return owners;
}

const EVANT_TTL = 10 * 60_000;

/**
 * בדיקת גישה לתלמיד אחד (נשמר דקה, כדי שגל של הודעות לא יחשב את הסינון שוב ושוב).
 * evant.contactPhones(): כל המספרים של אנשי הקשר באיבנט (לשיטה "מספר ייחודי"), נשמר עשר דקות; תקלה משאירה את הרשימה הקודמת.
 */
export function accessChecker(db, { evant = null } = {}) {
  let cached = null;
  let contacts = null;   // { at, phones: Set } | null
  async function evantPhones({ fresh = false } = {}) {
    if (!evant?.contactPhones) return null;
    if (contacts && Date.now() - contacts.at < (fresh ? 60_000 : EVANT_TTL)) return contacts;
    // an empty list is read again in a minute (a list that could not be read properly, not "nobody is a contact")
    try { const phones = new Set((await evant.contactPhones()).map(intlPhone).filter(Boolean)); contacts = { at: phones.size ? Date.now() : Date.now() - EVANT_TTL + 60_000, phones }; }
    catch (error) { console.error('evant contacts', String(error.message).slice(0, 120)); if (contacts) contacts.at = Date.now() - EVANT_TTL + 60_000; }   // try again in a minute
    return contacts;
  }
  /**
   * האם המספר הוא איש קשר פעיל באיבנט. כשהרשימה לא נקראה (אין חיבור, תקלה, או רשימה ריקה): לא חוסמים, חוץ משיטת "מספר ייחודי"
   * (strict), שבה רק הודעה שהגיעה דרך איבנט עוברת (ה־webhook כבר אימת אותה מול השיחה באיבנט).
   */
  async function inEvant(p, { strict, via }) {
    let list = await evantPhones();
    if (!list?.phones.size) return !strict || via === 'sms';
    if (list.phones.has(p)) return true;
    list = await evantPhones({ fresh: true });   // a contact added since the list was read
    return !!list?.phones.has(p);
  }
  async function snapshot(cfg) {
    const key = JSON.stringify(cfg.students.access);
    if (cached && cached.key === key && Date.now() - cached.at < 60_000) return cached;
    const rows = (await db.query('SELECT student_id, state, source FROM bot_access')).rows;
    const state = new Map(rows.map(r => [r.student_id, r]));
    let matched = null, owners = null, evantList = null;
    if (cfg.students.access.mode === 'filter' && cfg.students.access.filter) matched = await matchStudents(db, SYSTEM, cfg.students.access.filter).catch(() => new Set());
    if (cfg.students.access.mode === 'unique') { owners = await phoneOwners(db); evantList = await evantPhones(); }
    cached = { key, at: Date.now(), state, matched, owners, evant: evantList };
    return cached;
  }
  return {
    reset({ evant: alsoEvant = false } = {}) { cached = null; if (alsoEvant) contacts = null; },   // round 11 P3: a phone / Evant contact changed → read the Evant list again
    /**
     * phone: the number the message came from (default: the student's own phone). via 'sms' = it came through Evant, so it is an Evant number.
     * @returns {Promise<{ allowed: boolean, why?: string, source?: string }>}
     */
    async check(cfg, student, { phone = null, via = null } = {}) {
      if (!student) return { allowed: false, why: 'unknown' };
      if (!LIVE.has(student.status ?? 'active')) return { allowed: false, why: 'status' };
      const snap = await snapshot(cfg);
      const row = snap.state.get(student.id);
      if (row?.state === 'blocked') return { allowed: false, why: 'blocked' };
      const mode = cfg.students.access.mode;
      const p = intlPhone(phone) ?? intlPhone(student.phone);
      // an SMS from a number that is not an active Evant contact (missing, deleted, blocked): no answer, in every mode
      const evantOk = async () => !(via === 'sms' && cfg.students.access.evantCheck !== false && p && !(await inEvant(p, { strict: false, via })));
      const allow = async source => ((await evantOk()) ? { allowed: true, source } : { allowed: false, why: 'evant-inactive' });
      if (row?.state === 'open') return allow(row.source);
      if (mode === 'all') return allow('all');
      if (mode === 'filter' && snap.matched?.has(student.id)) return allow('filter');
      if (mode === 'unique') {
        if (!p) return { allowed: false, why: 'no-phone' };
        const own = snap.owners?.get(p);
        if (!own || own.size !== 1 || !own.has(`s:${student.id}`)) return { allowed: false, why: 'not-unique' };
        if (!(await inEvant(p, { strict: true, via }))) return { allowed: false, why: 'not-in-evant' };
        return allow('unique');
      }
      return { allowed: false, why: 'no-access' };
    },
    async snapshot(cfg) { return snapshot(cfg); },
  };
}

async function log(q, { studentId = null, action, source = null, detail = {}, userId = null }) {
  await q.query('INSERT INTO bot_access_log (student_id, action, source, detail, user_id) VALUES ($1,$2,$3,$4,$5)', [studentId, action, source, JSON.stringify(detail), userId]);
}

/** פתיחה, חסימה או הסרה (חזרה לברירת המחדל של השיטה) לכמה תלמידים יחד */
export async function setAccess(db, me, { ids, state, source = 'manual', note = null }) {
  if (!['open', 'blocked', 'remove'].includes(state)) throw fail(400, 'פעולה לא מוכרת');
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 2000);
  if (!list.length) throw fail(400, 'לא נבחרו תלמידים');
  const known = new Set((await db.query('SELECT id FROM students WHERE id = ANY($1::text[]) AND deleted_at IS NULL', [list])).rows.map(r => r.id));
  const valid = list.filter(id => known.has(id));
  if (!valid.length) throw fail(404, 'התלמידים לא נמצאו');
  let changed = 0;
  await db.tx(async q => {
    for (const id of valid) {
      const before = (await q.query('SELECT state FROM bot_access WHERE student_id = $1', [id])).rows[0]?.state ?? null;
      if (state === 'remove') {
        if (!before) continue;
        await q.query('DELETE FROM bot_access WHERE student_id = $1', [id]);
      } else {
        if (before === state) continue;
        await q.query(`INSERT INTO bot_access (student_id, state, source, note, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5, now())
          ON CONFLICT (student_id) DO UPDATE SET state = EXCLUDED.state, source = EXCLUDED.source, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`, [id, state, source, note ? String(note).slice(0, 300) : null, me?.id ?? null]);
      }
      await log(q, { studentId: id, action: state === 'remove' ? 'remove' : state === 'open' ? 'open' : 'block', source, detail: { before, ...(note ? { note: String(note).slice(0, 120) } : {}) }, userId: me?.id ?? null });
      changed++;
    }
    await audit(q, { userId: me?.id ?? null, action: 'bot.access', entity: 'settings', entityId: 'bot2', after: { state, source, count: changed } });
  });
  return { changed, unknown: list.length - valid.length };
}

/** פתיחת גישה לפי רשימת מספרי טלפון (מייבוא או מקבוצה באיבנט). מספר שלא נמצא לא נשמר. */
export async function openByPhones(db, me, phones, { source = 'import', detail = {} } = {}) {
  const wanted = [...new Set((phones ?? []).map(intlPhone).filter(Boolean))];
  if (!wanted.length) throw fail(400, 'לא נמצאו מספרי טלפון תקינים');
  const rows = await studentsInScope(db, SYSTEM);
  const byPhone = new Map();
  for (const s of rows) for (const p of [s.phone, s.phone_alt]) { const k = intlPhone(p); if (k) byPhone.set(k, [...(byPhone.get(k) ?? []), s]); }
  const ids = [], unmatched = [], ambiguous = [];
  for (const p of wanted) {
    const hits = (byPhone.get(p) ?? []).filter(s => LIVE.has(s.status ?? 'active'));
    if (hits.length === 1) ids.push(hits[0].id); else if (hits.length > 1) ambiguous.push(formatPhone(p)); else unmatched.push(formatPhone(p));
  }
  const r = ids.length ? await setAccess(db, me, { ids, state: 'open', source }) : { changed: 0 };
  await db.tx(q => log(q, { action: 'import', source, detail: { ...detail, phones: wanted.length, matched: ids.length, opened: r.changed, unmatched: unmatched.length, ambiguous: ambiguous.length }, userId: me?.id ?? null }));
  return { phones: wanted.length, matched: ids.length, opened: r.changed, unmatched, ambiguous };
}

/**
 * @param {{ db: any, evant?: { groupMembers?: (groupId: number) => Promise<string[]> } | null, checker: ReturnType<typeof accessChecker>, config: () => Promise<any> }} deps
 */
export function accessRoutes({ db, evant = null, checker, config }) {
  return {
    /** כל התלמידים, עם מצב הגישה של כל אחד. q: חיפוש; show: all / allowed / open / blocked / none */
    'GET /api/bot/access': async ({ me, url }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      const snap = await checker.snapshot(cfg);
      const rows = await studentsInScope(db, me);
      const names = displayNames(rows);
      const users = new Map((await db.query('SELECT id, display_name FROM users')).rows.map(u => [u.id, u.display_name]));
      const meta = new Map((await db.query('SELECT student_id, state, source, note, updated_by, updated_at FROM bot_access')).rows.map(r => [r.student_id, r]));
      const out = [];
      for (const s of rows) {
        if (s.status === 'left' && !meta.has(s.id)) continue;
        const a = await checker.check(cfg, s);
        const m = meta.get(s.id);
        out.push({ id: s.id, name: names.get(s.id), group: s.group_name ?? '', groupId: s.group_id, yeshiva: s.yeshiva_name ?? '', status: s.status ?? 'active', phone: s.phone ? formatPhone(s.phone) : null, phoneRaw: intlPhone(s.phone),
          state: m?.state ?? null, source: m?.source ?? (a.allowed ? a.source : null), note: m?.note ?? null, by: m?.updated_by ? users.get(m.updated_by) ?? null : null, at: m?.updated_at ?? null,
          allowed: a.allowed, why: a.why ?? null, matched: !!snap.matched?.has(s.id) });
      }
      return { mode: cfg.students.access.mode, filter: cfg.students.access.filter, students: out,
        counts: { allowed: out.filter(x => x.allowed).length, open: out.filter(x => x.state === 'open').length, blocked: out.filter(x => x.state === 'blocked').length, noPhone: out.filter(x => x.allowed && !x.phoneRaw).length,
          notUnique: out.filter(x => x.why === 'not-unique').length, notInEvant: out.filter(x => x.why === 'not-in-evant').length },
        evant: !!evant?.groupMembers, evantContacts: snap.evant ? { count: snap.evant.phones.size, at: new Date(snap.evant.at).toISOString() } : null };
    },
    'POST /api/bot/access': async ({ me, body }) => {
      need(me, 'settings.manage');
      const r = await setAccess(db, me, { ids: body.ids, state: body.state, source: body.source === 'filter' ? 'filter' : 'manual', note: body.note });
      checker.reset();
      return { ok: true, ...r };
    },
    /** פתיחת גישה לכל מי שמתאים לסינון (חד פעמי: מי שיתאים בעתיד לא נפתח לבד; לזה יש את שיטת "לפי סינון") */
    'POST /api/bot/access/filter': async ({ me, body }) => {
      need(me, 'settings.manage');
      const ids = await matchStudents(db, me, body.filter);
      if (!ids?.size) throw fail(400, 'אף תלמיד לא מתאים לסינון');
      const r = await setAccess(db, me, { ids: [...ids], state: body.state === 'blocked' ? 'blocked' : 'open', source: 'filter' });
      checker.reset();
      return { ok: true, matched: ids.size, ...r };
    },
    /** פתיחת גישה לפי מספרים שהודבקו (שורה לכל מספר) */
    'POST /api/bot/access/phones': async ({ me, body }) => {
      need(me, 'settings.manage');
      const list = Array.isArray(body.phones) ? body.phones : String(body.phones ?? '').split(/[\n,;]+/);
      const r = await openByPhones(db, me, list.slice(0, 3000), { source: 'import' });
      checker.reset();
      return { ok: true, ...r };
    },
    /** פתיחת גישה לחברי קבוצה באיבנט (קריאה בלבד מאיבנט; הקבוצה עצמה לא משתנה) */
    'POST /api/bot/access/evant': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!evant?.groupMembers) throw fail(503, 'החיבור לאיבנט לא מאפשר קריאת קבוצות');
      const groupId = Number(body.groupId);
      if (!Number.isInteger(groupId) || groupId <= 0) throw fail(400, 'מספר קבוצה לא תקין');
      let phones;
      try { phones = await evant.groupMembers(groupId); } catch (error) { throw fail(502, `איבנט לא החזירה את חברי הקבוצה: ${String(error.message).slice(0, 120)}`); }
      if (!phones?.length) throw fail(404, 'לא נמצאו חברים בקבוצה');
      const r = await openByPhones(db, me, phones, { source: 'evant', detail: { groupId } });
      checker.reset();
      return { ok: true, groupId, ...r };
    },
    'GET /api/bot/access/log': async ({ me, url }) => {
      need(me, 'settings.manage');
      const studentId = url.searchParams.get('student');
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
      const rows = (await db.query(`SELECT l.*, u.display_name, s.first_name, s.last_name FROM bot_access_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN students s ON s.id = l.student_id
        ${studentId ? 'WHERE l.student_id = $2' : ''} ORDER BY l.id DESC LIMIT $1`, studentId ? [limit, studentId] : [limit])).rows;
      return { log: rows.map(r => ({ id: Number(r.id), at: r.at, action: r.action, source: r.source, detail: r.detail ?? {}, by: r.display_name ?? (r.user_id === 'system' ? 'המערכת' : null),
        studentId: r.student_id, student: r.student_id ? `${r.last_name ?? ''} ${r.first_name ?? ''}`.trim() : null })) };
    },
  };
}

/** בהדגמה: "קבוצה באיבנט" מדומה (חצי מהתלמידים של קבוצת הרב פרידמן), כדי שאפשר יהיה לנסות את הייבוא בלי איבנט */
export function demoEvantGroups(db) {
  // round 11 P0: the rest of the connector's methods (groups, sending to groups, scheduled, contacts, members) from the in-memory client,
  // built once from the demo students: a contact for every student "in Evant", one group per registration group, and the pilot group.
  // Nothing is sent anywhere: sends are kept in memory (client.sent / client.scheduled).
  let memory = null;
  const client = () => (memory ??= (async () => {
    const rows = (await db.query(`SELECT s.id, s.first_name, s.last_name, s.phone, s.group_id, g.name AS group_name FROM students s LEFT JOIN registration_groups g ON g.id = s.group_id
      WHERE s.phone IS NOT NULL AND s.deleted_at IS NULL ORDER BY s.id`)).rows;
    const contacts = rows.map((r, i) => ({ id: 5001 + i, name: `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim() || 'תלמיד', phone: r.phone, deleted: i % 7 === 3, group: r.group_id, groupName: r.group_name }));
    const byGroup = new Map();
    for (const c of contacts) if (!c.deleted && c.group) byGroup.set(c.group, { name: c.groupName ?? c.group, members: [...(byGroup.get(c.group)?.members ?? []), c.id] });
    const groups = [...byGroup.values()].map((g, k) => ({ id: 101 + k, name: `שיעור ${g.name} (הדגמה)`, members: g.members }));
    groups.push({ id: 15711, name: 'נסיון מערכת AI (הדגמה)', members: contacts.filter(c => !c.deleted && c.group === 'friedman').filter((_, i) => i % 2 === 0).map(c => c.id) });
    // round 11 (bot-selfreg): a self-registration group, with new members whose names are typed as people type them (made-up 555 numbers)
    const selfreg = [['מענדי גולדברג קבוצה פ״ז לוד', '6465550101'], ['שנ"ז ליברמן', '6465550102'], ['יוסי כהן', '6465550103'], ['ש. פרידמן', '6465550104'], ['Mendy Weiss', '6465550105']];
    selfreg.forEach(([name, phone], k) => contacts.push({ id: 5901 + k, name, phone }));
    groups.push({ id: 15800, name: 'הרשמה עצמית: קבוצה (הדגמה)', members: selfreg.map((_, k) => 5901 + k) });
    return createMemoryEvant({ contacts, groups });
  })());
  const via = name => async (...args) => (await client())[name](...args);
  const methods = ['sendSms', 'sendToContact', 'sendToGroups', 'previewMessage', 'findContact', 'searchContacts', 'getContact', 'createContact', 'updateContact', 'deleteContact',
    'contactGroups', 'addGroupMembers', 'removeGroupMembers', 'groups', 'listMessages', 'scheduledMessages', 'groupContacts'];
  return { demo: true, ...Object.fromEntries(methods.map(m => [m, via(m)])),
    // in the demo every 7th student (from the 4th) is "not in Evant", so the unique-phone mode shows that case too
    contactPhones: async () => (await db.query('SELECT phone FROM students WHERE phone IS NOT NULL AND deleted_at IS NULL ORDER BY id')).rows.filter((_, i) => i % 7 !== 3).map(r => r.phone),
    groupMembers: async () => (await db.query("SELECT phone FROM students WHERE group_id = 'friedman' AND phone IS NOT NULL AND deleted_at IS NULL ORDER BY id")).rows.filter((_, i) => i % 2 === 0).map(r => r.phone) };
}
