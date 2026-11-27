// round 11 P3: a student's phone updated from the staff (rabbis') channel of the bot, with the Evant contact and its groups,
// as the old Apps Script bot's phone maintenance did (PhoneMaintenance.gs / Code.gs prepareStudentPhones_, applyStudentPhonePlan_).
// rishum's students table is the source of truth for phones (Daatasys is retired).
//
// Two parts:
// - planPhones(): every check BEFORE any write, for 1..maxPairs name/phone pairs: names in the staff member's own scope (a question
//   for an unknown or ambiguous name, never a guess), full US numbers only and typed in the conversation (no guessed prefix), no
//   number twice, no number that belongs to another student, a parent or a staff member, no unfinished earlier update of the same
//   student, the groups mapped to the student's origin yeshiva / registration group, the Evant contact of the new number (none, or
//   this student's, never blocked, deleted or opted out), and the old contact (deleted only if it is surely this student's alone).
//   An existing correct phone with every required group is a no-op.
// - the job (routes below), after the staff member's code: one job per proposal (one code for the whole batch), one item per
//   student, steps in this order, each written down as it happens:
//     save   the phone in rishum (the old primary kept as the extra phone, or in an internal note), all items in one transaction
//     contact create or verify the Evant contact of the new number
//     groups add the mapped groups, then read them back
//     old    soft-delete the old contact (only after the new one is verified; re-checked that nobody else uses that number)
//   A failure stops the job where it is: confirming the same code again, the command "המשך עדכון טלפונים" or the bot screen resumes
//   it (every Evant step reads before it writes, so nothing is done twice), and the reply says exactly what is done and what is left.
import { fullFirstName } from './names.mjs';   // round 15: the full first name ("מנחם מענדל", not "מ\"מ") when only the short one is stored
import { audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { usPhone, intlPhone, formatPhone } from './phones.mjs';
import { studentsInScope } from './staff.mjs';
import { cacheFor } from './cache.mjs';
import { recordFault } from './faults.mjs';
import { toE164 } from './integrations/evant.mjs';
import { matchName, MATCH_MIN } from '../public/name-match.mjs';
import { fillText, pairKey } from '../public/bot-shared.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIE = 0.06;                  // two candidates closer than this = not one clear student (as public/name-match.mjs parseNameList)

export const STAGE_LABEL = { save: 'שמירת הטלפון במערכת', contact: 'איש הקשר באיבנט', groups: 'הוספה לקבוצות באיבנט', old: 'מחיקת איש הקשר הישן', done: 'הושלם' };
const ORDER = ['save', 'contact', 'groups', 'old', 'done'];
/** why the old contact is not deleted (shown in the proposal) */
export const OLD_KEPT = { off: 'לפי ההגדרות', shared: 'המספר הישן שייך גם לאדם אחר', several: 'יש באיבנט כמה אנשי קשר עם המספר הישן', 'other-name': 'איש הקשר הישן רשום בשם אחר' };

/** the first word of a command setting ("המשך עדכון טלפונים, המשך טלפונים" → "המשך עדכון טלפונים") */
export const commandWord = v => String(v ?? '').split(/[,\n]/).map(x => x.trim()).filter(Boolean)[0] ?? '';
const words = v => String(v ?? '').replace(/["״׳'`]/g, '').replace(/[()\-–־,.]/g, ' ').split(/\s+/).filter(Boolean).filter(w => !['ישיבת', 'ישיבה', 'מתיבתא', 'קבוצת', 'קבוצה', 'הרב', 'מ', 'ב'].includes(w));
/** a place (yeshiva / group name) fits a hint when all the words of one are in the other ("עטרות" fits "ישיבת תות״ל עטרות") */
const fitsPlace = (place, hint) => { const a = words(place), b = words(hint).map(w => w.replace(/^[מב](?=[א-ת]{3,})/, '')); return !!a.length && !!b.length && (b.every(w => a.includes(w)) || a.every(w => b.includes(w))); };
const nameRow = s => ({ id: s.id, name: `${s.last_name} ${s.first_name}`, last_name: s.last_name, first_name: s.first_name, first_name_full: s.first_name_full, nickname: s.nickname, first_name_en: s.first_name_en, last_name_en: s.last_name_en, father_name: s.father_name });
/** does an Evant contact name fit the student (either order, nicknames, English)? */
/**
 * Round 15, the yeshiva's name for an Evant contact: the full name (the nickname only when another student of the same yeshiva has
 * the same name), "קבוצה פ״ז" (alumni: "בוגרי קבוצה" and their own year), and the origin yeshiva. Example:
 * "שלום דוב בער ריבקין קבוצה פ״ז כפר חב״ד", "יששכר דוב וובר בוגרי קבוצה פ״ו קרית גת".
 */
export function evantContactName(s, roster = []) {
  const first = String((s.first_name_full || fullFirstName(s.first_name ?? ''))).trim();
  const last = String(s.last_name ?? '').trim();
  const same = x => x.id !== s.id && String(x.first_name_full || x.first_name || '').trim() === first && String(x.last_name ?? '').trim() === last && (x.yeshiva_name ?? '') === (s.yeshiva_name ?? '');
  const nick = s.nickname && roster.some(same) ? ` (${String(s.nickname).trim()})` : '';
  const alumni = /בוגר/.test(s.group_name ?? '');
  const year = String(s.kvutza_year ?? '').trim().replace(/^תש/, '');
  const kvutza = year ? `${alumni ? 'בוגרי קבוצה' : 'קבוצה'} ${year}` : alumni ? 'בוגרי קבוצה' : '';
  return [`${first} ${last}${nick}`, kvutza, s.yeshiva_name ?? ''].map(x => String(x).trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
}

export const fitsName = (contactName, who) => !!String(contactName ?? '').trim() && (matchName(String(contactName), [{ ...who, id: 'x' }], { limit: 1, min: 0 })[0]?.score ?? 0) >= MATCH_MIN;

/** may this staff member update phones through the bot (the topic switch, "who may", and the permission)? */
export function mayUsePhones(cfg, me) {
  const p = cfg?.staff?.phones;
  if (!me || !p || cfg.staff.topics?.phones === false || !can(me, 'students.edit')) return false;
  return p.who !== 'chosen' || p.users.includes(me.id);
}

/** the full US numbers written in these texts ("+1 (718) 555-0101", "718.555.0101", "17185550101"); never a 7-digit number */
export function typedNumbers(texts) {
  const out = new Set();
  for (const t of texts) for (const m of String(t ?? '').matchAll(/(?<!\d)(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g)) { const p = usPhone(m[0]); if (p) out.add(p); }
  return out;
}

/** every phone in rishum and whose it is: students (phone, extra phone), parents (father, mother, extra) and staff users */
export async function phoneOwners(db) {
  const owners = new Map();
  const add = (raw, o) => { const k = intlPhone(raw); if (k) owners.set(k, [...(owners.get(k) ?? []), o]); };
  const rows = (await db.query(`SELECT s.id, s.phone, s.phone_alt, f.father_phone, f.mother_phone, f.parents_phone_alt FROM students s
    LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id WHERE s.deleted_at IS NULL`)).rows;
  for (const r of rows) {
    add(r.phone, { kind: 'student', studentId: r.id }); add(r.phone_alt, { kind: 'student', studentId: r.id });
    for (const p of [r.father_phone, r.mother_phone, r.parents_phone_alt]) add(p, { kind: 'parent', studentId: r.id });
  }
  for (const u of (await db.query('SELECT id, phone, extra_phones FROM users WHERE is_active AND deleted_at IS NULL')).rows) for (const p of [u.phone, ...(u.extra_phones ?? [])]) add(p, { kind: 'staff', userId: u.id });
  return owners;
}
/** the owners of a phone other than this student himself (another student, a parent — also his own — or a staff member) */
export const othersOf = (owners, phone, studentId) => (owners.get(phone) ?? []).filter((o, i, all) => !(o.kind === 'student' && o.studentId === studentId) && all.findIndex(x => x.kind === o.kind && x.studentId === o.studentId && x.userId === o.userId) === i);

/** the Evant contacts with exactly this number, live and deleted (a contact only in the "deleted" search is marked deleted) */
async function contactsWith(evant, phone) {
  const out = new Map();
  for (const c of await evant.searchContacts(phone.slice(2), { limit: 100, deleted: false })) if (c?.id && toE164(c.phone) === phone) out.set(c.id, c);
  for (const c of await evant.searchContacts(phone.slice(2), { limit: 100, deleted: true })) if (c?.id && toE164(c.phone) === phone && !out.has(c.id)) out.set(c.id, { ...c, deleted: true });
  return [...out.values()];
}
const blockedContact = (c, d) => !!(c?.deleted || c?.blocked || c?.optedOut || d?.deleted || d?.optedOut || d?.contact?.deleted || d?.contact?.blocked);

/**
 * The groups of a student by the mapping: everyone + his origin yeshiva + his registration group.
 * round 11 (bot-selfreg): a 'group+yeshiva' row (registration group + origin yeshiva, e.g. an alumnus of "בוגרי קבוצה" from yeshiva X →
 * "בוגרי קבוצה - X") beats the plain 'yeshiva' rows for the students it fits; "כל התלמידים" still applies unless opts.pairAll is false.
 * With opts.pairStrict (default), a student of a registration group that has 'group+yeshiva' rows, but none for his yeshiva, gets no plain
 * yeshiva groups either (so an alumnus never lands in the current-year group of his origin); hasYeshiva is then false (a question).
 * Settings without 'group+yeshiva' rows give exactly what they gave before.
 */
export function groupsFor(rules, s, opts = {}) {
  const of = (by, key) => rules.filter(r => r.by === by && (by === 'all' || r.key === key)).flatMap(r => r.groups);
  const pair = s.group_id && s.yeshiva_id ? of('group+yeshiva', pairKey(s.group_id, s.yeshiva_id)) : [];
  const pairedGroup = opts.pairStrict !== false && !!s.group_id && rules.some(r => r.by === 'group+yeshiva' && r.key.startsWith(`${s.group_id}|`));
  const yeshiva = pair.length || pairedGroup || !s.yeshiva_id ? [] : of('yeshiva', s.yeshiva_id);
  const all = pair.length && opts.pairAll === false ? [] : of('all');
  return { groups: [...new Set([...all, ...pair, ...yeshiva, ...(s.group_id ? of('group', s.group_id) : [])])], hasYeshiva: pair.length > 0 || yeshiva.length > 0 };
}

/** a query word is a place word, also with a prefix letter ("מלוד" = "לוד") */
const sameWord = (w, p) => w === p || (w.length === p.length + 1 && 'מבל'.includes(w[0]) && w.slice(1) === p);
const fitsHint = (s, hint) => [s.yeshiva_name, s.group_name, s.nickname, s.father_name].some(v => v && fitsPlace(v, hint));
const clear = cands => { const [top, second] = cands; return !!top && top.score >= MATCH_MIN && (!second || top.score - second.score >= TIE); };

/** one name (and an origin hint) against the staff member's students: { student } | { ambiguous: [rows] } | { notFound } */
function resolveName(pair, roster, byId) {
  const name = String(pair.name ?? '').trim();
  const hint = String(pair.origin ?? '').trim();
  let cands = matchName(name, roster, { limit: 12, min: 0.45 });
  if (hint) {
    const strong = cands.filter(c => c.score >= MATCH_MIN);
    const fit = strong.filter(c => fitsHint(byId.get(c.studentId), hint));
    if (!fit.length && strong.length) return { ambiguous: strong.slice(0, 5).map(c => byId.get(c.studentId)) };   // the origin fits none of them: ask, never pick
    cands = fit;
  } else if (!clear(cands)) {
    // not one clear student: maybe an origin is written inside the name ("גולדברג מ״מ מלוד", "הלפרין בני עטרות") — the words of a
    // yeshiva or group of his students. Used only when it leaves exactly one student (a surname like a group name never misleads).
    const q = words(name);
    const places = [...new Set(roster.flatMap(s => [s.yeshiva_name, s.group_name]).filter(Boolean))];
    for (const place of places) {
      const pw = words(place);
      if (!pw.length || q.length <= pw.length || !pw.every(p => q.some(w => sameWord(w, p)))) continue;
      const rest = q.filter(w => !pw.some(p => sameWord(w, p))).join(' ');
      const again = matchName(rest, roster, { limit: 12, min: 0.45 }).filter(c => fitsHint(byId.get(c.studentId), place));
      if (clear(again)) return { student: byId.get(again[0].studentId) };
    }
  }
  if (!cands.length || cands[0].score < MATCH_MIN) return { notFound: true };   // only weak look-alikes: not him
  if (clear(cands)) return { student: byId.get(cands[0].studentId) };
  const top = cands[0].score;
  return { ambiguous: cands.filter(c => c.score >= top - 0.15).slice(0, 5).map(c => byId.get(c.studentId)) };
}

/** the open (unfinished) phone updates of these students: studentId → job id */
async function busyStudents(db, ids) {
  if (!ids.length) return new Map();
  return new Map((await db.query("SELECT student_id, job_id FROM evant_sync_items WHERE student_id = ANY($1::text[]) AND state IN ('open', 'stopped')", [ids])).rows.map(r => [r.student_id, Number(r.job_id)]));
}

/**
 * Every check before any write. pairs: [{ name, origin?, phone }] from the bot, or [{ studentId, phone }] when a confirmed job is
 * checked again. typed: the full numbers written in the conversation (null = not checked, e.g. a call from the app).
 * @returns {Promise<{ questions: string[], items: any[] }>}
 */
export async function planPhones({ db, me, evant, cfg, pairs, typed = null }) {
  const ps = cfg.staff.phones;
  const T = ps.texts;
  const cmd = { 'המשך': commandWord(ps.commands.resume), 'ביטול': commandWord(ps.commands.drop) };
  const ask = (key, vars = {}) => fillText(T[key], { ...cmd, ...vars });
  const list = Array.isArray(pairs) ? pairs.filter(p => p && typeof p === 'object') : [];
  if (!list.length) throw fail(400, 'אין זוגות של שם ומספר');
  if (list.length > ps.maxPairs) return { questions: [ask('tooMany', { 'מספר': ps.maxPairs })], items: [] };

  const seen = new Set();
  const roster = (await studentsInScope(db, me)).filter(s => s.status !== 'left' && !seen.has(s.id) && seen.add(s.id));
  const names = displayNames(roster);
  const byId = new Map(roster.map(s => [s.id, { ...s, name: names.get(s.id) }]));
  const people = [...byId.values()];
  const label = s => `${s.name}${[s.yeshiva_name, s.group_name].filter(Boolean).length ? ` (${[s.yeshiva_name, s.group_name].filter(Boolean).join(', ')})` : ''}`;
  const questions = [];
  const found = [];
  for (const pair of list) {
    const raw = String(pair.phone ?? '').trim();
    const who = pair.studentId ? byId.get(String(pair.studentId)) : null;
    const shown = who?.name ?? String(pair.name ?? '').trim();
    const phone = /^[+\d\s().-]+$/.test(raw) ? usPhone(raw) : null;
    if (!phone) { questions.push(ask('badPhone', { 'שם': shown, 'מספר': raw })); continue; }
    if (typed && !typed.has(phone)) { questions.push(ask('notTyped', { 'שם': shown, 'מספר': raw })); continue; }
    if (pair.studentId) {
      if (!who) throw fail(404, 'התלמיד לא נמצא');
      found.push({ s: who, phone });
      continue;
    }
    const r = resolveName(pair, people, byId);
    if (r.student) found.push({ s: r.student, phone });
    else if (r.notFound) questions.push(ask('notFound', { 'שם': shown }));
    else questions.push(ask('ambiguous', { 'שם': shown, 'אפשרויות': r.ambiguous.map(label).join(' / ') }));
  }
  // no partial batch: one question about anything unclear, and nothing is prepared
  if (questions.length) return { questions, items: [] };
  for (const f of found) {
    if (found.filter(x => x.phone === f.phone).length > 1) { questions.push(ask('samePhone', { 'מספר': formatPhone(f.phone) })); break; }
  }
  for (const f of found) {
    if (found.filter(x => x.s.id === f.s.id).length > 1) { questions.push(ask('sameStudent', { 'שם': f.s.name })); break; }
  }
  if (questions.length) return { questions, items: [] };
  const busy = await busyStudents(db, found.map(f => f.s.id));
  for (const f of found) if (busy.has(f.s.id)) questions.push(ask('busy', { 'שם': f.s.name }));
  if (questions.length) return { questions, items: [] };

  const owners = await phoneOwners(db);
  for (const f of found) {
    const others = othersOf(owners, f.phone, f.s.id);
    if (!others.length) continue;
    // who owns it: a name only for students in his own scope (never names of other groups)
    const o = others[0];
    const st = o.studentId ? byId.get(o.studentId) : null;
    const owner = o.kind === 'staff' ? 'איש צוות במערכת' : o.kind === 'parent' ? (o.studentId === f.s.id ? 'הורה שלו' : st ? `הורה של ${st.name}` : 'הורה של תלמיד אחר') : st ? `תלמיד אחר: ${st.name}` : 'תלמיד אחר';
    questions.push(ask('owned', { 'שם': f.s.name, 'מספר': formatPhone(f.phone), 'בעלים': owner }));
  }
  if (questions.length) return { questions, items: [] };

  const evantOn = !!ps.evant;
  if (evantOn && !evant?.searchContacts) return { questions: [ask('evantDown')], items: [] };
  const items = [];
  try {
    for (const { s, phone } of found) {
      const oldE = intlPhone(s.phone);
      const changing = oldE !== phone;
      // the extra phone: the old primary is kept there (the old bot kept it in extra_phone); taken by another number → a note in the file
      let newAlt = s.phone_alt ?? null, note = null;
      if (changing) {
        if (intlPhone(newAlt) === phone) newAlt = null;                      // the extra phone becomes the primary
        if (ps.keepOld && s.phone) {
          const keep = oldE ?? String(s.phone).trim();
          if (!newAlt || intlPhone(newAlt) === oldE) newAlt = keep;
          else if (ps.altTaken === 'replace') { note = `עדכון טלפון: המספר הראשי הקודם ${formatPhone(keep)} נשמר כטלפון הנוסף, במקום ${formatPhone(newAlt)}.`; newAlt = keep; }
          else note = `עדכון טלפון: המספר הראשי הקודם היה ${formatPhone(keep)} (הטלפון הנוסף ${formatPhone(newAlt)} נשאר).`;
        }
      }
      const item = { studentId: s.id, name: s.name, contactName: evantContactName(s, people), yeshiva: s.yeshiva_name ?? null, group: s.group_name ?? null, who: nameRow(s),
        newPhone: phone, oldPhone: s.phone ?? null, oldAlt: s.phone_alt ?? null, newAlt, note, changing, evant: evantOn,
        groups: [], missing: [], contactId: null, oldContactId: null, oldKept: null, current: !changing };
      if (evantOn) {
        const g = groupsFor(ps.rules, s, ps);
        if (ps.needMapping && !g.hasYeshiva) { questions.push(ask('noMap', { 'שם': s.name, 'ישיבה': s.yeshiva_name || 'בלי ישיבת מוצא' })); continue; }
        item.groups = g.groups;
        const hits = await contactsWith(evant, phone);
        if (hits.length > 1) { questions.push(ask('contactDup', { 'שם': s.name, 'מספר': formatPhone(phone) })); continue; }
        item.missing = [...g.groups];
        if (hits.length === 1) {
          const c = hits[0];
          const d = await evant.contactGroups(c.id, { includeDeleted: true });
          if (blockedContact(c, d) || (changing && !fitsName(c.name || d.contact?.name, item.who))) { questions.push(ask('contactBad', { 'שם': s.name, 'מספר': formatPhone(phone) })); continue; }
          item.contactId = c.id;
          const have = new Set((d.groups ?? []).map(x => x.id));
          item.missing = g.groups.filter(x => !have.has(x));
        }
        item.current = !changing && !!item.contactId && !item.missing.length;
        // the old contact: deleted only when it is surely this student's alone (never a number someone else in rishum uses)
        if (changing && oldE && usPhone(oldE)) {
          if (!ps.deleteOld) item.oldKept = 'off';
          else if (othersOf(owners, oldE, s.id).length) item.oldKept = 'shared';
          else {
            const olds = (await contactsWith(evant, oldE)).filter(c => !c.deleted);
            if (olds.length > 1) item.oldKept = 'several';
            else if (olds.length === 1) { if (fitsName(olds[0].name, item.who)) item.oldContactId = olds[0].id; else item.oldKept = 'other-name'; }
          }
        }
      }
      items.push(item);
    }
  } catch (error) {
    if (error.status) throw error;
    console.error('phones: evant check', String(error.message).slice(0, 160));
    return { questions: [ask('evantDown')], items: [] };
  }
  return { questions, items: questions.length ? [] : items };
}

/** the fields that must still be the same when the code confirms what the proposal showed */
const fingerprint = p => JSON.stringify([p.studentId, p.newPhone, p.changing, p.oldPhone ?? null, p.oldAlt ?? null, p.newAlt ?? null, !!p.note, !!p.evant, [...(p.groups ?? [])].sort((a, b) => a - b), p.contactId ?? null, p.oldContactId ?? null]);

/** one line of the proposal for one student */
export function planLine(p, groupName = id => String(id)) {
  if (p.current) return `${p.name}: ${formatPhone(p.newPhone)}, כבר מעודכן (ללא שינוי)`;
  const parts = [p.changing ? `${formatPhone(p.newPhone)}${p.oldPhone ? ` במקום ${formatPhone(p.oldPhone)}` : ''}` : `${formatPhone(p.newPhone)} (כבר במערכת)`];
  if (p.changing && (p.newAlt ?? null) !== (p.oldAlt ?? null)) parts.push(p.newAlt ? `טלפון נוסף: ${formatPhone(p.newAlt)}` : 'בלי טלפון נוסף');
  if (p.note) parts.push('המספר הקודם יירשם בהערה בתיק');
  if (p.evant) {
    parts.push(p.contactId ? 'איש הקשר באיבנט קיים' : 'איש קשר חדש באיבנט');
    if (p.missing.length) parts.push(`קבוצות: ${p.missing.map(groupName).join(', ')}`);
    if (p.oldContactId) parts.push('איש הקשר הישן יימחק (מחיקה רכה)');
    else if (p.oldKept) parts.push(`איש הקשר הישן נשאר (${OLD_KEPT[p.oldKept]})`);
  }
  return `${p.name}${p.yeshiva ? ` (${p.yeshiva})` : ''}: ${parts.join('; ')}`;
}

/** the stages still ahead of an item */
const remaining = it => ORDER.slice(ORDER.indexOf(it.stage), -1).filter(s => (s !== 'old' || it.plan.oldContactId) && (s === 'save' ? it.plan.changing : it.plan.evant));
/** "כהן משה: הושלם. לוי יוסף: נעצר בשלב הוספה לקבוצות באיבנט (...); נשאר: ..." */
export function jobDetails(items) {
  return items.map(it => {
    const n = it.plan.name;
    if (it.state === 'done') return `${n}: הושלם`;
    if (it.state === 'dropped') {
      const did = ORDER.slice(0, ORDER.indexOf(it.stage)).filter(s => (s === 'save' ? it.plan.changing : it.plan.evant)).map(s => STAGE_LABEL[s]);
      return `${n}: בוטל${did.length ? ` (בוצע: ${did.join(', ')})` : ''}`;
    }
    const left = remaining(it).map(s => STAGE_LABEL[s]).join(', ');
    if (it.state === 'stopped') return `${n}: נעצר בשלב ${STAGE_LABEL[it.stage]}${it.error ? ` (${it.error})` : ''}; נשאר: ${left}`;
    return `${n}: ממתין (${left})`;
  }).join('. ');
}

/** a job as the screen, the tool and the commands show it */
function view(job, items, names = new Map()) {
  return { id: Number(job.id), state: job.state, at: job.created_at, finishedAt: job.finished_at, by: names.get(job.created_by) ?? job.created_by, via: job.via, error: job.error, evant: job.evant,
    items: items.map(it => ({ studentId: it.student_id, name: it.plan.name, phone: formatPhone(it.plan.newPhone), stage: it.stage, stageLabel: STAGE_LABEL[it.stage], state: it.state, error: it.error, left: it.state === 'done' ? [] : remaining(it).map(s => STAGE_LABEL[s]),
      steps: (it.steps ?? []).map(s => s.step) })) };
}

/**
 * @param {{ db: any, cipher: any, evant?: any, now?: () => Date, config: () => Promise<any>, onChange?: () => void }} deps
 * onChange: a phone or an Evant contact changed (the bot clears its access caches: the 'unique' access mode reads Evant contacts)
 */
export function evantSync({ db, cipher, evant = null, now = () => new Date(), config, onChange = () => {} }) {
  const changed = () => { try { cacheFor(db).noteWrite(); onChange(); } catch (error) { console.error('phones: cache', error.message); } };
  const running = new Set();      // jobs being run right now in this process (a second resume waits instead of racing)
  const itemsOf = async jobId => (await db.query('SELECT * FROM evant_sync_items WHERE job_id = $1 ORDER BY pos', [jobId])).rows.map(r => ({ ...r, contact_id: r.contact_id == null ? null : Number(r.contact_id) }));
  const jobByKey = async key => (await db.query('SELECT * FROM evant_sync_jobs WHERE key = $1', [key])).rows[0] ?? null;
  async function mark(it, patch, entry = null) {
    Object.assign(it, patch);
    if (entry) it.steps = [...(it.steps ?? []), { ...entry, at: now().toISOString() }];
    await db.query('UPDATE evant_sync_items SET stage = $3, state = $4, contact_id = $5, error = $6, steps = $7, updated_at = now() WHERE job_id = $1 AND pos = $2',
      [it.job_id, it.pos, it.stage, it.state, it.contact_id ?? null, it.error ?? null, JSON.stringify(it.steps ?? [])]);
  }
  const stepError = message => Object.assign(new Error(message), { step: true });

  /** a new job with its items (in the caller's transaction q). A student with an unfinished update → 409 */
  async function createJob(q, { key, me, via, plans, texts, cmd }) {
    const job = (await q.query('INSERT INTO evant_sync_jobs (key, evant, created_by, via) VALUES ($1,$2,$3,$4) RETURNING *', [key, plans.some(p => p.evant), me.id, via])).rows[0];
    for (const [pos, p] of plans.entries()) {
      const stage = p.current ? 'done' : p.changing ? 'save' : p.evant ? 'contact' : 'done';
      try {
        await q.query('INSERT INTO evant_sync_items (job_id, pos, student_id, plan, stage, state, contact_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [job.id, pos, p.studentId, JSON.stringify(p), stage, stage === 'done' ? 'done' : 'open', p.contactId ?? null]);
      } catch (error) {
        if (String(error.code) === '23505' || /unique|duplicate/i.test(String(error.message))) throw fail(409, fillText(texts.busy, { 'שם': p.name, ...cmd }));
        throw error;
      }
    }
    return job;
  }

  /** step save, for every item that changes its phone, in the transaction q: all saved, or nothing */
  async function saveAll(q, job, me, T, cmd) {
    const items = (await q.query("SELECT * FROM evant_sync_items WHERE job_id = $1 AND stage = 'save' AND state = 'open' ORDER BY pos", [job.id])).rows;
    for (const it of items) {
      const p = it.plan;
      const r = await q.query(`UPDATE students SET phone = $2, phone_alt = $3, updated_at = now() WHERE id = $1 AND deleted_at IS NULL
        AND phone IS NOT DISTINCT FROM $4 AND phone_alt IS NOT DISTINCT FROM $5 RETURNING id`, [p.studentId, p.newPhone, p.newAlt ?? null, p.oldPhone ?? null, p.oldAlt ?? null]);
      if (!r.rows.length) throw fail(409, fillText(T.changed, { 'שם': p.name, ...cmd }));
      await audit(q, { userId: me.id, action: 'student.update', entity: 'student', entityId: p.studentId, before: { phone: p.oldPhone ?? null, phone_alt: p.oldAlt ?? null }, after: { phone: p.newPhone, phone_alt: p.newAlt ?? null } });
      if (p.note) {
        const n = await q.query("INSERT INTO student_notes (student_id, visibility, body_enc, author_id) VALUES ($1, 'internal', $2, $3) RETURNING id", [p.studentId, cipher.encrypt(p.note), me.id]);
        await audit(q, { userId: me.id, action: 'note.create', entity: 'student_note', entityId: String(n.rows[0].id), after: { studentId: p.studentId, visibility: 'internal' } });
      }
      const next = p.evant ? 'contact' : 'done';
      await q.query('UPDATE evant_sync_items SET stage = $3, state = $4, steps = steps || $5::jsonb, updated_at = now() WHERE job_id = $1 AND pos = $2',
        [it.job_id, it.pos, next, next === 'done' ? 'done' : 'open', JSON.stringify([{ step: 'saved', at: now().toISOString() }])]);
    }
    return items.length;
  }

  // ===== the Evant steps of one item (each reads before it writes, so a resume never does a step twice) =====
  async function stepContact(it) {
    const p = it.plan;
    let id = it.contact_id ?? p.contactId ?? null;
    const hits = await contactsWith(evant, p.newPhone);
    const live = hits.filter(c => !c.deleted);
    let created = false;
    if (id) { if (!live.some(c => c.id === id)) throw stepError('איש הקשר באיבנט כבר אינו עם המספר החדש'); }
    else if (live.length === 1 && fitsName(live[0].name, p.who)) id = live[0].id;        // made by an earlier attempt whose answer was lost
    else if (hits.length) throw stepError('באיבנט יש איש קשר אחר או מחוק עם המספר החדש');
    else {
      await evant.createContact({ name: p.contactName, phone: p.newPhone });
      const again = (await contactsWith(evant, p.newPhone)).filter(c => !c.deleted);
      if (again.length !== 1) throw stepError('איש הקשר החדש לא אומת באיבנט');
      id = again[0].id;
      created = true;
      changed();
    }
    const d = await evant.contactGroups(id);
    if (blockedContact(d.contact, d)) throw stepError('איש הקשר חסום או הוסר מרשימת התפוצה');
    await mark(it, { stage: 'groups', contact_id: id, error: null }, { step: created ? 'contact-created' : 'contact-verified', detail: id });
  }
  async function stepGroups(it) {
    const id = it.contact_id;
    const have = new Set(((await evant.contactGroups(id)).groups ?? []).map(g => g.id));
    for (const g of it.plan.groups) {
      if (have.has(g)) continue;
      it.error = `קבוצה ${g}`;
      await evant.addGroupMembers(g, [id]);
      await mark(it, { error: null }, { step: 'group-added', detail: g });
    }
    const now2 = new Set(((await evant.contactGroups(id)).groups ?? []).map(g => g.id));
    const missing = it.plan.groups.filter(g => !now2.has(g));
    if (missing.length) throw stepError(`הקבוצות ${missing.join(', ')} לא אומתו באיבנט`);
    const next = it.plan.oldContactId ? 'old' : 'done';
    await mark(it, { stage: next, state: next === 'done' ? 'done' : 'open', error: null }, { step: 'groups-verified' });
  }
  async function stepOld(it) {
    const p = it.plan;
    const oldE = intlPhone(p.oldPhone);
    // checked again now: nobody else in rishum uses the old number, and the contact is still the old number under this student's name
    if (othersOf(await phoneOwners(db), oldE, it.student_id).length) return mark(it, { stage: 'done', state: 'done' }, { step: 'old-kept', detail: 'shared' });
    let d = await evant.contactGroups(p.oldContactId, { includeDeleted: true });
    if (!(d.deleted || d.contact?.deleted)) {
      if (toE164(d.contact?.phone) !== oldE || !fitsName(d.contact?.name, p.who)) return mark(it, { stage: 'done', state: 'done' }, { step: 'old-kept', detail: 'changed' });
      await evant.deleteContact(p.oldContactId);
      d = await evant.contactGroups(p.oldContactId, { includeDeleted: true });
      if (!(d.deleted || d.contact?.deleted)) throw stepError('המחיקה של איש הקשר הישן לא אומתה');
      changed();
    }
    await mark(it, { stage: 'done', state: 'done', error: null }, { step: 'old-deleted', detail: p.oldContactId });
  }

  /** the Evant steps of a job, item after item; stops at the first failure. → { stopped, items } */
  async function runEvant(job, me) {
    if (running.has(Number(job.id))) throw fail(409, 'העדכון הזה מתבצע ברגע זה. אפשר לבדוק את המצב בעוד רגע.');
    running.add(Number(job.id));
    try {
      const items = await itemsOf(job.id);
      const evantOn = !!(await config()).staff.phones.evant;
      await db.query("UPDATE evant_sync_jobs SET state = 'open', error = NULL, updated_at = now() WHERE id = $1 AND state IN ('open', 'stopped')", [job.id]);
      for (const it of items) {
        if (['done', 'dropped'].includes(it.state) || it.stage === 'save') continue;
        try {
          if (!evantOn) throw stepError('תחזוקת איש הקשר באיבנט כבויה בהגדרות הבוט');
          if (!evant?.searchContacts) throw stepError('אין חיבור לאיבנט');
          if (it.state === 'stopped') await mark(it, { state: 'open' });
          if (it.stage === 'contact') await stepContact(it);
          if (it.stage === 'groups') await stepGroups(it);
          if (it.stage === 'old') await stepOld(it);
        } catch (error) {
          const reason = error.step ? error.message : `${it.error ? `${it.error}: ` : ''}${error.uncertain ? 'לא ידוע אם הפעולה בוצעה באיבנט (ההמשך יבדוק קודם)' : `איבנט: ${String(error.message).replace(/^EVANT /, '').slice(0, 90)}`}`;
          await mark(it, { state: 'stopped', error: reason.slice(0, 160) });
          await db.query("UPDATE evant_sync_jobs SET state = 'stopped', error = $2, updated_at = now() WHERE id = $1", [job.id, `${it.plan.name}: ${reason}`.slice(0, 300)]);
          recordFault(db, { kind: 'bot', severity: 'warn', summary: 'עדכון טלפון של תלמיד נעצר באמצע (איבנט).', details: { job: Number(job.id), stage: it.stage, error: String(error.message).slice(0, 200) }, userId: me?.id ?? null, studentId: it.student_id }).catch(() => {});
          return { stopped: true, items };
        }
      }
      await finish(job.id, items);
      return { stopped: false, items };
    } finally { running.delete(Number(job.id)); }
  }
  async function finish(jobId, items) {
    if (items.every(it => ['done', 'dropped'].includes(it.state))) await db.query("UPDATE evant_sync_jobs SET state = 'done', error = NULL, updated_at = now(), finished_at = now() WHERE id = $1 AND state <> 'dropped'", [jobId]);
  }
  const textsOf = async () => { const ps = (await config()).staff.phones; return { ps, T: ps.texts, cmd: { 'המשך': commandWord(ps.commands.resume), 'ביטול': commandWord(ps.commands.drop) } }; };
  const mine = (me, job) => job.created_by === me.id || can(me, 'settings.manage');
  /** this person's unfinished jobs (or one job by id) */
  async function openJobs(me, jobId = null) {
    const rows = (await db.query(`SELECT * FROM evant_sync_jobs WHERE state IN ('open', 'stopped') ${jobId ? 'AND id = $1' : 'AND created_by = $1'} ORDER BY id`, [jobId ? Number(jobId) : me.id])).rows;
    return rows.filter(j => mine(me, j));
  }
  async function views(rows) {
    const ids = [...new Set(rows.map(j => j.created_by).filter(Boolean))];
    const names = new Map(ids.length ? (await db.query('SELECT id, display_name FROM users WHERE id = ANY($1::text[])', [ids])).rows.map(u => [u.id, u.display_name]) : []);
    const out = [];
    for (const j of rows) out.push(view(j, await itemsOf(j.id), names));
    return out;
  }

  /** resume this person's unfinished jobs (or one, by id): { ok, reply, jobs } */
  async function resume(me, jobId = null) {
    const { T, cmd } = await textsOf();
    const jobs = await openJobs(me, jobId);
    if (!jobs.length) return { ok: true, reply: fillText(T.noJob, cmd), jobs: [] };
    const lines = [];
    for (const job of jobs) {
      const r = await runEvant(job, me);
      if (r.stopped) return { ok: false, reply: fillText(T.stopped, { ...cmd, 'פירוט': jobDetails(r.items) }), jobs: await views([job]) };
      lines.push(jobDetails(r.items));
    }
    return { ok: true, reply: fillText(T.resumed, { ...cmd, 'פירוט': lines.join('. ') }), jobs: await views(jobs) };
  }
  /** give up this person's unfinished jobs: what was done stays done, the students are free for a new update */
  async function drop(me, jobId = null) {
    const { T, cmd } = await textsOf();
    const jobs = await openJobs(me, jobId);
    if (!jobs.length) return { ok: true, reply: fillText(T.noJob, cmd), jobs: [] };
    const lines = [];
    for (const job of jobs) {
      if (running.has(Number(job.id))) throw fail(409, 'העדכון הזה מתבצע ברגע זה. אפשר לבטל אותו אחרי שייעצר.');
      await db.query("UPDATE evant_sync_items SET state = 'dropped', updated_at = now() WHERE job_id = $1 AND state IN ('open', 'stopped')", [job.id]);
      await db.query("UPDATE evant_sync_jobs SET state = 'dropped', updated_at = now(), finished_at = now() WHERE id = $1", [job.id]);
      await audit(db, { userId: me.id, action: 'student.phones.drop', entity: 'settings', entityId: String(job.id) });
      lines.push(jobDetails(await itemsOf(job.id)));
    }
    return { ok: true, reply: fillText(T.dropped, { ...cmd, 'פירוט': lines.join('. ') }), jobs: [] };
  }
  /** the recent jobs: his own (all of them with settings.manage) */
  async function recent(me, { all = false, limit = 10 } = {}) {
    const rows = (await db.query(`SELECT * FROM evant_sync_jobs WHERE created_at > now() - interval '30 days' ${all ? '' : 'AND created_by = $2'} ORDER BY id DESC LIMIT $1`, all ? [limit] : [limit, me.id])).rows;
    return views(rows);
  }

  const routes = {
    /**
     * Run what a proposal of the bot showed (or the same from the app): body { key: UUID, phase: 'rishum' | 'evant' | 'all',
     * items: [{ studentId, phone, expect }] }. The first call checks everything again and must find what was shown (expect);
     * phase 'rishum' saves the phones (all or nothing), phase 'evant' runs the Evant steps. Calling it again with the same key resumes.
     */
    'POST /api/student/phones': async ({ me, body, ip }) => {
      need(me, 'students.edit');
      const key = String(body?.key ?? '');
      if (!UUID.test(key)) throw fail(400, 'חסר מזהה עדכון');
      const phase = ['rishum', 'evant', 'all'].includes(body?.phase) ? body.phase : 'all';
      const cfg = await config();
      const { T, cmd } = await textsOf();
      if (ip === 'bot' && cfg.staff.topics?.phones === false) throw fail(409, 'עדכון הטלפונים בבוט כבוי כרגע בהגדרות, ולכן לא בוצע דבר.');
      let job = await jobByKey(key);
      if (job && !mine(me, job)) throw fail(404, 'העדכון לא נמצא');
      if (job?.state === 'dropped') throw fail(409, 'העדכון הזה בוטל. אפשר לבקש עדכון חדש.');
      if (!job) {
        const list = (Array.isArray(body?.items) ? body.items : []).slice(0, 31);
        if (!list.length || list.length > 30) throw fail(400, 'אין טלפונים לעדכן');
        const fresh = await planPhones({ db, me, evant, cfg, pairs: list.map(i => ({ studentId: String(i?.studentId ?? ''), phone: String(i?.phone ?? '') })) });
        if (fresh.questions.length) throw fail(409, fresh.questions.join(' '));
        // the code confirms exactly what was shown: anything different since (phone, extra phone, contacts, groups) → nothing is done
        for (const [i, p] of fresh.items.entries()) if (list[i]?.expect && fingerprint(list[i].expect) !== fingerprint(p)) throw fail(409, fillText(T.changed, { 'שם': p.name, ...cmd }));
        const via = me.mcp ? 'mcp' : ip === 'bot' ? 'bot' : 'app';
        if (phase === 'evant') job = await db.tx(q => createJob(q, { key, me, via, plans: fresh.items, texts: T, cmd }));
        else {
          job = await db.tx(async q => { const j = await createJob(q, { key, me, via, plans: fresh.items, texts: T, cmd }); await saveAll(q, j, me, T, cmd); return j; });
          changed();
        }
      } else if (phase !== 'evant') {
        if (await db.tx(q => saveAll(q, job, me, T, cmd))) changed();
      }
      let items = await itemsOf(job.id);
      if (phase !== 'rishum' && job.evant) {
        const r = await runEvant(job, me);
        items = r.items;
        if (r.stopped) throw fail(502, fillText(T.stopped, { ...cmd, 'פירוט': jobDetails(items) }));
      } else await finish(job.id, items);
      return { ok: true, job: (await views([(await db.query('SELECT * FROM evant_sync_jobs WHERE id = $1', [job.id])).rows[0]]))[0] };
    },
    /** resume his unfinished phone updates (jobId: one of them; another person's only with settings.manage) */
    'POST /api/student/phones/resume': async ({ me, body }) => { need(me, 'students.edit'); return resume(me, body?.jobId ?? null); },
    /** give up his unfinished phone updates (what was done stays) */
    'POST /api/student/phones/drop': async ({ me, body }) => { need(me, 'students.edit'); return drop(me, body?.jobId ?? null); },
    /**
     * Round 15, a one-time fix the user asked for: Evant contacts of alumni still say "קבוצה פ״ז". For every alumnus with a year of
     * his own, each contact of his numbers that carries "קבוצה פ״ז" and fits his name is renamed to "בוגרי קבוצה <his year>"
     * (the rest of the name stays). apply: false = only count and show a few; true = rename.
     */
    'POST /api/evant/alumni-names': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!evant?.updateContact) throw fail(503, 'החיבור לאיבנט לא זמין');
      const apply = body?.apply === true;
      const roster = (await studentsInScope(db, me)).filter(x => /בוגר/.test(x.group_name ?? '') && x.kvutza_year && !/פ.?ז$/.test(String(x.kvutza_year)));
      const wrong = /(בוגרי\s+)?קבוצה\s*פ[״"'׳]?ז/;
      const out = { alumni: roster.length, checked: 0, toFix: 0, fixed: 0, failed: 0, samples: [] };
      for (const st of roster) {
        const year = String(st.kvutza_year).replace(/^תש/, '');
        for (const phone of [...new Set([intlPhone(st.phone), intlPhone(st.phone_alt)].filter(p => p && usPhone(p)))]) {
          out.checked++;
          let hits = [];
          try { hits = (await contactsWith(evant, phone)).filter(c => !c.deleted); } catch { out.failed++; continue; }
          for (const c of hits) {
            if (!wrong.test(c.name ?? '') || !fitsName(c.name, nameRow(st))) continue;
            const name = String(c.name).replace(wrong, `בוגרי קבוצה ${year}`).replace(/\s+/g, ' ').trim();
            if (name === c.name) continue;
            out.toFix++;
            if (out.samples.length < 5) out.samples.push({ from: c.name, to: name });
            if (!apply) continue;
            try { await evant.updateContact(c.id, { name }); out.fixed++; } catch { out.failed++; }
          }
        }
      }
      if (apply) await audit(db, { userId: me.id, action: 'evant.alumni_names', entity: 'evant', entityId: 'contacts', after: { fixed: out.fixed, failed: out.failed } });
      return out;
    },
    /** his phone updates of the last 30 days (everyone's with settings.manage and ?all=1) */
    'GET /api/student/phones/jobs': async ({ me, url }) => {
      need(me, 'students.edit');
      return { jobs: await recent(me, { all: can(me, 'settings.manage') && url?.searchParams?.get('all') === '1', limit: 20 }) };
    },
    /** the bot screen: the lists for the mapping (yeshivot, registration groups, Evant groups) and the recent phone updates */
    'GET /api/bot/phones': async ({ me }) => {
      need(me, 'settings.manage');
      const yeshivot = (await db.query('SELECT id, name FROM yeshivot ORDER BY sort_order, name')).rows;
      const groups = (await db.query('SELECT id, name FROM registration_groups ORDER BY sort_order, name')).rows;
      let evantGroups = null, evantError = null;
      if (evant?.groups) { try { evantGroups = (await evant.groups()).map(g => ({ id: g.id, name: g.name })); } catch (error) { evantError = String(error.message).slice(0, 160); } }
      return { yeshivot, groups, evantGroups, evantError, evant: !!evant?.searchContacts, jobs: await recent(me, { all: true, limit: 15 }) };
    },
  };
  return { routes, resume, drop, recent };
}
