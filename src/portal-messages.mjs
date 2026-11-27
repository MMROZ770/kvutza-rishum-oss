// הודעות מהצוות להורים ולתלמידים באזור האישי.
// - למי: כולם, תלמידים שנבחרו, הסינון המתקדם (אותו עץ כללים כמו בכל המערכת), תצוגה שמורה, או רשימת מעקב. קהל שלא נבחר או שאינו מוכר: שגיאה,
//   לא "כולם" (הודעה אישית לא יכולה להפוך בטעות להודעה לכל המשפחות).
// - מי רואה: ההורים, התלמיד, או שניהם.
// - כל הודעה מוצגת עד שלוחצים "הבנתי" (task 4.4, R1: no choice of frequency; the messages no longer block the card, so each one
//   waits for "הבנתי"). The column frequency stays, with no migration, and is not a choice: a message written before as "once"
//   (first_login) is not shown again to whoever saw it before ONCE_SEEN_BEFORE (that counts as "הבנתי"); any view after it waits
//   for "הבנתי". "pinned" and "every_login" close on "הבנתי" like any other message.
//   הודעה בלי שם של תלמיד בתוכה (בלי {שם} וכדומה) נספרת לפי הכתובת: אבא לשני בנים רואה אותה פעם אחת, ונרשם פעם אחת.
// - אישור קריאה: מי ראה כל הודעה, מתי וכמה פעמים. נרשם רק מה שבאמת הוצג למחובר.
import { audit, displayNames, loadPrincipal } from './store.mjs';
import { can } from './permissions.mjs';
import { matchStudents } from './filters.mjs';
import { testGroupsNamed } from './test-groups.mjs';
import { normalizeFilter, describeFilter } from '../public/filter-core.mjs';
import { fillTemplate } from './messages.mjs';
import { cacheFor } from './cache.mjs';
import { localDate } from './schedule.mjs';
import { fullFirstName } from './names.mjs';
import { accessOf } from './tracking.mjs';
import { portalSettings } from './portal-settings.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
/** task 4.4 (R1): the one way a message is shown. The stored values first_login / every_login / pinned are read as this one (see visible) */
export const FREQUENCY = { until_dismissed: 'עד שלוחצים "הבנתי"' };
/**
 * Task 4.4 (R1, 2026-11-25): a view of a message stored as "once" (first_login) from before this moment counts as "הבנתי" (the old
 * rule showed it in one sign-in only, and whoever saw it is not shown it again). A view from this moment on, even of the same
 * message (after "להציג שוב לכולם", an edit, or a paused message switched on later), waits for "הבנתי" like any message. A fixed
 * moment in the code, with no migration: the day the rule was written (it is already past, so a view made today by the new rule
 * is never read as an old one).
 */
export const ONCE_SEEN_BEFORE = new Date('2026-11-25T00:00:00Z');
export const TONE = { info: 'הודעה', praise: 'מילה טובה', warn: 'חשוב' };
export const WHO = { parent: 'ההורים', student: 'התלמיד' };
export const AUDIENCE = { all: 'כל התלמידים', students: 'תלמידים שנבחרו', filter: 'סינון מתקדם', view: 'תצוגה שמורה', list: 'רשימת מעקב' };
/** מה שאפשר לשלב בהודעה באזור האישי. {אחוז נוכחות} אינו כאן: ההורה רואה את האחוז בכרטיס עצמו, מעודכן לאותו רגע. */
export const MESSAGE_PLACEHOLDERS = { '{שם פרטי}': 'שם פרטי', '{שם}': 'השם המלא', '{שם משפחה}': 'שם משפחה', '{שם האב}': 'שם האב', '{שם האם}': 'שם האם', '{קבוצה}': 'קבוצה', '{ישיבה}': 'ישיבה' };
const PLACEHOLDER_FIELD = { '{שם פרטי}': 'firstName', '{שם}': 'name', '{שם משפחה}': 'lastName', '{שם האב}': 'fatherName', '{שם האם}': 'motherName', '{קבוצה}': 'group', '{ישיבה}': 'yeshiva' };
export const TITLE_MAX = 120, BODY_MAX = 2000;
const SYSTEM = { id: 'system-portal', name: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };

/** כל מה שנראה כמו {משהו} בטקסט */
const usedPlaceholders = text => [...new Set(String(text ?? '').match(/\{[^{}\n]{1,40}\}/g) ?? [])];
/** הודעה בלי פרט של תלמיד בתוכה זהה לכל הילדים של אותו הורה, ולכן נספרת לפי הכתובת ולא לפי כתובת ותלמיד */
const perAddress = m => !usedPlaceholders(`${m.title}\n${m.body}`).length;
const placeholdersOf = s => (!s ? {} : { name: `${s.first_name_full || fullFirstName(s.first_name ?? '')} ${s.last_name}`.trim(), firstName: s.first_name_full || fullFirstName(s.first_name ?? ''),
  lastName: s.last_name ?? '', fatherName: s.f_father ?? s.father_name ?? '', motherName: s.f_mother ?? '', yeshiva: s.yeshiva_name ?? '', group: s.group_name ?? '', overall: '—' });

/** הכותרת והתוכן אחרי בדיקה: לא ריקים, לא ארוכים מדי (נדחה, לא נחתך), ורק עם מה שאפשר לשלב */
function checkedText(rawTitle, rawBody) {
  const title = String(rawTitle ?? '').replace(/\s+/g, ' ').trim();
  const body = String(rawBody ?? '').replace(/\r/g, '').trim();
  if (!title) throw fail(400, 'צריך כותרת להודעה');
  if (!body) throw fail(400, 'צריך תוכן להודעה');
  if (title.length > TITLE_MAX) throw fail(400, `הכותרת ארוכה מדי: ${title.length} תווים (עד ${TITLE_MAX}). ההודעה לא נשמרה.`);
  if (body.length > BODY_MAX) throw fail(400, `התוכן ארוך מדי: ${body.length} תווים (עד ${BODY_MAX}). ההודעה לא נשמרה.`);
  const unknown = usedPlaceholders(`${title}\n${body}`).filter(p => !Object.hasOwn(MESSAGE_PLACEHOLDERS, p));
  if (unknown.includes('{אחוז נוכחות}')) throw fail(400, 'אי אפשר לשלב {אחוז נוכחות} בהודעה באזור האישי: ההורה רואה את האחוז בכרטיס עצמו. אפשר לשלב: ' + Object.keys(MESSAGE_PLACEHOLDERS).join(', '));
  if (unknown.length) throw fail(400, `${unknown.join(', ')}: אי אפשר לשלב בהודעה. אפשר לשלב: ${Object.keys(MESSAGE_PLACEHOLDERS).join(', ')}`);
  return { title, body };
}

export function portalMessages({ db, now = () => new Date() }) {
  const audienceCache = new Map();          // id|updated_at -> { at, ids }

  /**
   * קהל תקין מתוך מה שנשלח: { audience, dropped }. קהל חסר או מסוג לא מוכר: 400 (לא "כולם").
   * prev: ההודעה שנערכת. תלמיד שהיה ברשימה שלה וכבר אינו קיים (או כבר אינו בהיקף) מוסר מהרשימה ונספר ב־dropped,
   * כדי שאפשר יהיה לערוך הודעה גם אחרי שאחד מהתלמידים נמחק. בהודעה חדשה תלמיד כזה הוא שגיאה.
   */
  async function cleanAudience(raw, me = null, { prev = null } = {}) {
    const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    if (!Object.hasOwn(AUDIENCE, a.kind)) throw fail(400, 'צריך לבחור למי ההודעה: all (כל התלמידים), students (תלמידים שנבחרו), filter (סינון מתקדם) או view (תצוגה שמורה). ההודעה לא נשמרה.');
    if (a.kind === 'students') {
      const ids = [...new Set((Array.isArray(a.studentIds) ? a.studentIds : []).map(String))];
      if (!ids.length) throw fail(400, 'צריך לבחור לפחות תלמיד אחד');
      if (ids.length > 2000) throw fail(400, 'אפשר לבחור עד 2,000 תלמידים. לקהל גדול יותר אפשר לבחור סינון או "כל התלמידים".');
      const found = new Set((await db.query('SELECT id FROM students WHERE id = ANY($1::text[]) AND deleted_at IS NULL', [ids])).rows.map(r => r.id));
      const mine = me ? new Set((await cacheFor(db).students(me, { tests: true })).map(s => s.id)) : null;   // round 22: picked by id, test group or not
      const was = new Set(prev?.audience?.kind === 'students' ? prev.audience.studentIds ?? [] : []);
      const keep = [];
      let dropped = 0;
      for (const id of ids) {
        if (found.has(id) && (!mine || mine.has(id))) keep.push(id);
        else if (was.has(id)) dropped++;
        else throw fail(found.has(id) ? 403 : 400, found.has(id) ? 'אין לך הרשאה לאחד התלמידים' : 'אחד התלמידים לא נמצא');
      }
      if (!keep.length) throw fail(400, 'אף אחד מהתלמידים שברשימה כבר אינו קיים. צריך לבחור לפחות תלמיד אחד.');
      return { audience: { kind: 'students', studentIds: keep }, dropped };
    }
    if (a.kind === 'filter') {
      const filter = normalizeFilter(a.filter);
      if (!filter) throw fail(400, 'הסינון ריק. אפשר לבחור "כל התלמידים".');
      if (JSON.stringify(filter).length > 20_000) throw fail(400, 'הסינון ארוך מדי');
      return { audience: { kind: 'filter', filter }, dropped: 0 };
    }
    if (a.kind === 'view') {
      const viewId = Number(a.viewId);
      if (!Number.isInteger(viewId)) throw fail(400, 'צריך לבחור תצוגה שמורה');
      const v = (await db.query('SELECT id, user_id, shared, name, state FROM saved_views WHERE id = $1', [viewId])).rows[0];
      // אותו כלל כמו במסך התצוגות: תצוגה שלי או תצוגה משותפת. תצוגה פרטית של משתמש אחר לא נחשפת כאן (לא השם שלה ולא כמה תלמידים בה).
      // תצוגה שההודעה כבר משתמשת בה נשארת, גם כשמי שעורך עכשיו אינו הבעלים שלה.
      const kept = prev?.audience?.kind === 'view' && Number(prev.audience.viewId) === viewId;
      if (!v || (me && !kept && v.user_id !== me.id && !v.shared)) throw fail(400, 'התצוגה השמורה לא נמצאה');
      if (!normalizeFilter(v.state?.filter)) throw fail(400, 'בתצוגה הזו אין סינון מתקדם, ולכן אי אפשר לדעת את מי היא כוללת');
      return { audience: { kind: 'view', viewId: Number(v.id) }, dropped: 0 };
    }
    if (a.kind === 'list') {
      const listId = Number(a.listId);
      if (!Number.isInteger(listId)) throw fail(400, 'צריך לבחור רשימת מעקב');
      const l = (await db.query('SELECT id, owner_id, shares, title FROM tracking_lists WHERE id = $1', [listId])).rows[0];
      // אותו כלל כמו במסך רשימות המעקב: רשימה שלי, שמשותפת איתי, או כל רשימה למי שמנהל רשימות. רשימה שההודעה כבר משתמשת בה נשארת.
      const kept = prev?.audience?.kind === 'list' && Number(prev.audience.listId) === listId;
      if (!l || (me && !kept && !accessOf(me, l))) throw fail(400, 'רשימת המעקב לא נמצאה');
      return { audience: { kind: 'list', listId: Number(l.id) }, dropped: 0 };
    }
    return { audience: { kind: 'all' }, dropped: 0 };
  }

  /**
   * התלמידים של הודעה: null = כולם. תמיד בתוך ההיקף של מי שיצר אותה (רב כיתה שכתב "לכל התלמידים" מגיע רק לתלמידים שלו).
   * הסינון מחושב מחדש פעם בדקה (אחוזי הנוכחות משתנים). יוצר שכבר אינו משתמש פעיל: אף אחד (ברשימה: "לא מוצגת", ואדמין יכול לקחת אותה אליו).
   */
  async function audienceIds(m) {
    const a = m.audience ?? {};
    const key = `${m.id}|${new Date(m.updated_at).getTime()}`;
    const hit = audienceCache.get(key);
    if (hit && !db.memory && now().getTime() - hit.at < 60_000) return hit.ids;
    const creator = m.created_by ? await loadPrincipal(db, m.created_by) : null;
    let ids;
    if (!creator) ids = new Set();
    else {
      // round 22 (the user's decision): a test group's student is in the audience only when picked by id (students), or when the
      // filter picks his test group by name (filter). Never through everyone, a saved view or a tracking list (src/test-groups.mjs).
      const all = await cacheFor(db).students(SYSTEM, { tests: true });
      const mine = await cacheFor(db).students(creator, { tests: true });
      const scope = new Set(mine.map(s => s.id)).size === new Set(all.map(s => s.id)).size ? null : new Set(mine.map(s => s.id));
      const test = new Set(all.filter(s => s.group_is_test).map(s => s.id));
      if (a.kind === 'students') ids = new Set((a.studentIds ?? []).filter(id => !scope || scope.has(id)));
      else if (a.kind === 'list') ids = new Set((await db.query('SELECT student_id FROM tracking_members WHERE list_id = $1', [Number(a.listId)])).rows.map(r => r.student_id).filter(id => (!scope || scope.has(id)) && !test.has(id)));     // רשימה שנמחקה: אף אחד
      else if (a.kind === 'filter' || a.kind === 'view') {
        let filter = a.filter;
        if (a.kind === 'view') filter = (await db.query('SELECT state FROM saved_views WHERE id = $1', [Number(a.viewId)])).rows[0]?.state?.filter ?? null;
        ids = (filter ? await matchStudents(db, creator, filter, { today: localDate(now()), tests: a.kind === 'filter' ? testGroupsNamed(filter) : null }) : null) ?? new Set();     // תצוגה שנמחקה: אף אחד
      } else ids = scope ? new Set([...scope].filter(id => !test.has(id))) : null;   // everyone: null, and visible() keeps a test group out of it
    }
    if (audienceCache.size > 300) audienceCache.clear();
    audienceCache.set(key, { at: now().getTime(), ids });
    return ids;
  }

  const live = async () => (await db.query(`SELECT * FROM portal_messages WHERE deleted_at IS NULL AND active AND starts_at <= $1 AND (ends_at IS NULL OR ends_at > $1) ORDER BY (tone = 'warn') DESC, created_at DESC LIMIT 200`, [now()])).rows;

  /**
   * ההודעות שמוצגות עכשיו למחובר בתיק של תלמיד אחד, עם השורה ב"מי ראה" של כל אחת: [{ m, seen, out }].
   * זה המקור היחיד ל"מה מוצג": גם הכרטיס, גם הרישום של "ראיתי" וגם "הבנתי" עוברים דרכו.
   */
  async function visible({ studentId, viewer, relation, session = null }) {
    const rows = await live();
    if (!rows.length) return [];
    const exact = new Map(), any = new Map();
    for (const r of (await db.query('SELECT * FROM portal_message_seen WHERE viewer = $1', [viewer.value])).rows) {
      const k = String(r.message_id);
      if (r.student_id === studentId) exact.set(k, r);
      const cur = any.get(k);
      // לפי כתובת: שורה אחת מייצגת את ההורה. אם יש כמה (מלפני השינוי), זו שנסגרה קודמת, ואחריה הראשונה.
      if (!cur || (r.dismissed_at && !cur.dismissed_at) || (!!r.dismissed_at === !!cur.dismissed_at && new Date(r.first_seen_at) < new Date(cur.first_seen_at))) any.set(k, r);
    }
    const st = (await cacheFor(db).students(SYSTEM, { tests: true })).find(x => x.id === studentId);
    const ph = placeholdersOf(st);
    // תלמיד בקבוצה שסגורה להורים (למשל "בוגרי קבוצה"): הודעות מגיעות אליו בלבד, גם כשההורים שלו הורשו להיכנס
    const closed = !!st?.group_id && (await portalSettings(db)).login.parentsOffGroups.includes(st.group_id);
    const out = [];
    for (const m of rows) {
      if (relation !== 'staff' && !m.who.includes(relation)) continue;
      if (relation === 'parent' && closed) continue;
      const ids = await audienceIds(m);
      if (ids && !ids.has(studentId)) continue;
      if (!ids && st?.group_is_test) continue;                              // round 22: "everyone" is never a test group
      const s = (perAddress(m) ? any : exact).get(String(m.id)) ?? null;
      if (relation !== 'staff') {
        // task 4.4: every message is shown until "הבנתי", whatever was stored (pinned and every_login too, and a dismissal is for good)
        if (s?.dismissed_at) continue;
        // a message stored as "once" (first_login, written before): a view from before ONCE_SEEN_BEFORE counts as "הבנתי"
        if (m.frequency === 'first_login' && s && new Date(s.first_seen_at) < ONCE_SEEN_BEFORE) continue;
      }
      out.push({ m, seen: s, out: { id: Number(m.id), title: fillTemplate(m.title, ph), body: fillTemplate(m.body, ph), tone: m.tone, frequency: 'until_dismissed', dismissible: true,
        at: m.starts_at, ...(relation === 'staff' ? { preview: true, who: m.who } : {}) } });
    }
    return out;
  }

  /**
   * ההודעות שמוצגות עכשיו למי שמחובר, בתיק של תלמיד אחד.
   * relation: parent / student / staff (איש צוות רואה את כל מה שמופנה לתלמיד, כתצוגה מקדימה, בלי שנרשם שראה).
   * session: מזהה אטום של החיבור הנוכחי באזור האישי (recorded with a view and a dismissal).
   */
  const forViewer = async args => (await visible(args)).map(x => x.out);

  /**
   * ההודעות הוצגו (נקרא מהאזור האישי אחרי התצוגה). נרשמות רק הודעות שמוצגות עכשיו למחובר הזה בתיק הזה:
   * אי אפשר לרשום "ראיתי" על הודעה שלא הופנתה אליו, שעוד לא התחילה או שכבר נסגרה.
   */
  async function markSeen({ ids, studentId, viewer, relation = 'parent', session = null }) {
    const list = new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger).slice(0, 50));
    if (!list.size) return { ok: true };
    for (const x of await visible({ studentId, viewer, relation, session })) {
      if (!list.has(x.out.id)) continue;
      // הודעה שנספרת לפי הכתובת וכבר נרשמה בתיק של בן אחר: מעדכנים את אותה שורה, ולא פותחים שורה שנייה לאותו הורה
      const row = perAddress(x.m) && x.seen ? x.seen.student_id : studentId;
      await db.query(`INSERT INTO portal_message_seen (message_id, viewer, student_id, first_session) VALUES ($1,$2,$3,$4)
        ON CONFLICT (message_id, viewer, student_id) DO UPDATE SET last_seen_at = now(), views = portal_message_seen.views + (CASE WHEN portal_message_seen.last_seen_at < now() - interval '5 minutes' THEN 1 ELSE 0 END)`,
      [x.out.id, viewer.value, row, session]);
    }
    return { ok: true };
  }

  /** "הבנתי": ההודעה נסגרת למבקש, לתמיד (task 4.4: every message, a "pinned" one too). רק הודעה שמוצגת לו עכשיו. */
  async function dismiss({ id, studentId, viewer, relation = 'parent', session = null }) {
    const x = (await visible({ studentId, viewer, relation, session })).find(v => v.out.id === Number(id));
    if (!x) throw fail(404, 'ההודעה לא נמצאה');
    const row = perAddress(x.m) && x.seen ? x.seen.student_id : studentId;
    await db.query(`INSERT INTO portal_message_seen (message_id, viewer, student_id, first_session, dismissed_at, dismissed_session) VALUES ($1,$2,$3,$4,now(),$4)
      ON CONFLICT (message_id, viewer, student_id) DO UPDATE SET dismissed_at = now(), dismissed_session = EXCLUDED.dismissed_session, last_seen_at = now()`, [x.out.id, viewer.value, row, session]);
    return { ok: true };
  }

  // ===== הצוות =====
  /** מצב ההודעה. orphan: הכותב כבר אינו משתמש פעיל, ולכן אף אחד לא רואה אותה עד שאדמין לוקח אותה אליו. */
  const stateOf = m => (!m.active ? 'paused' : new Date(m.starts_at) > now() ? 'future' : m.ends_at && new Date(m.ends_at) <= now() ? 'ended' : m.author_active === false ? 'orphan' : 'live');
  // frequency: always until_dismissed (task 4.4), whatever the column holds
  const shape = (m, extra = {}) => ({ id: Number(m.id), title: m.title, body: m.body, tone: m.tone, toneText: TONE[m.tone], audience: m.audience, who: m.who, frequency: 'until_dismissed', frequencyText: FREQUENCY.until_dismissed,
    startsAt: m.starts_at, endsAt: m.ends_at, active: m.active, createdAt: m.created_at, updatedAt: m.updated_at, contentChangedAt: m.content_changed_at ?? null, createdBy: m.created_name ?? m.created_by, createdById: m.created_by,
    perAddress: perAddress(m), state: stateOf(m), ...extra });

  async function audienceText(a) {
    if (a.kind === 'students') return a.studentIds.length === 1 ? 'תלמיד אחד שנבחר' : `${a.studentIds.length} תלמידים שנבחרו`;
    if (a.kind === 'filter') return `סינון: ${describeFilter(a.filter)}`;
    if (a.kind === 'view') { const v = (await db.query('SELECT name FROM saved_views WHERE id = $1', [Number(a.viewId)])).rows[0]; return v ? `תצוגה שמורה: ${v.name}` : 'תצוגה שמורה שנמחקה (אף אחד לא רואה)'; }
    if (a.kind === 'list') { const l = (await db.query('SELECT title FROM tracking_lists WHERE id = $1', [Number(a.listId)])).rows[0]; return l ? `רשימת מעקב: ${l.title}` : 'רשימת מעקב שנמחקה (אף אחד לא רואה)'; }
    return 'כל התלמידים';
  }

  /** כמה מהתלמידים בקבוצה שסגורה להורים: שם ההודעה מגיעה לתלמיד בלבד */
  async function studentsOnlyCount(rows) {
    const off = new Set((await portalSettings(db)).login.parentsOffGroups);
    return off.size ? rows.filter(s => s.group_id && off.has(s.group_id)).length : 0;
  }

  /** התלמידים הנוכחיים (פעילים ובניסיון: who see it now) שהקהל כולל, כשההודעה שייכת ל־authorId: מזהים ממוינים לפי שם, והשורות שלהם */
  async function currentAudience(audience, authorId, tag) {
    const ids = await audienceIds({ id: `preview-${tag}`, updated_at: new Date(Date.now() + Math.random() * 1000), audience, created_by: authorId });
    const rows = await cacheFor(db).students(SYSTEM, { tests: true });   // round 22: a test group's student picked by id counts; "everyone" leaves the group out
    const byId = new Map();
    // task 4.4 (R1): a suspended student and his parents do not sign in, so he is not counted (round 12 counted him: they signed in then)
    for (const s of rows) if (!byId.has(s.id) && ['active', 'trial'].includes(s.status ?? 'active')) byId.set(s.id, s);
    return { rows: (ids ? [...ids] : [...byId.keys()].filter(id => !byId.get(id).group_is_test)).filter(id => byId.has(id)).map(id => byId.get(id)), names: displayNames(rows.filter(s => !s.group_is_test || ids?.has(s.id))) };
  }

  /** לכמה מהתלמידים חסר ערך לכל דבר ששולב בטקסט: [{ placeholder, label, count }] (למשל "ל־3 תלמידים חסר שם האב") */
  function missingValues(text, rows) {
    return usedPlaceholders(text).filter(p => Object.hasOwn(PLACEHOLDER_FIELD, p)).map(p => ({ placeholder: p, label: MESSAGE_PLACEHOLDERS[p],
      count: rows.filter(s => !String(placeholdersOf(s)[PLACEHOLDER_FIELD[p]] ?? '').trim()).length })).filter(x => x.count > 0);
  }

  async function list() {
    const rows = (await db.query(`SELECT m.*, u.display_name AS created_name, (u.id IS NOT NULL AND u.is_active AND u.deleted_at IS NULL) AS author_active,
        (SELECT count(*)::int FROM portal_message_seen s WHERE s.message_id = m.id) AS seen, (SELECT count(*)::int FROM portal_message_seen s WHERE s.message_id = m.id AND s.dismissed_at IS NOT NULL) AS dismissed
      FROM portal_messages m LEFT JOIN users u ON u.id = m.created_by WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 300`)).rows;
    const out = [];
    for (const m of rows) {
      const ids = await audienceIds(m).catch(() => new Set());
      out.push(shape(m, { audienceText: await audienceText(m.audience), students: ids ? ids.size : null, seen: m.seen, dismissed: m.dismissed }));
    }
    return out;
  }

  /** ההודעה, אם המשתמש רשאי לערוך אותה (הכותב, או מי שמנהל את ההגדרות) */
  async function editable(me, id) {
    const m = (await db.query('SELECT m.*, u.display_name AS created_name FROM portal_messages m LEFT JOIN users u ON u.id = m.created_by WHERE m.id = $1 AND m.deleted_at IS NULL', [Number(id)])).rows[0];
    if (!m) throw fail(404, 'ההודעה לא נמצאה');
    if (m.created_by !== me.id && !can(me, 'settings.manage')) throw fail(403, 'אפשר לערוך רק הודעה שאתה כתבת');
    return m;
  }

  /**
   * כמה תלמידים (ומי) נכללים בקהל, לפני השמירה. text: הכותרת והתוכן, כדי לומר לכמה תלמידים חסר ערך למה ששולב.
   * messageId: ההודעה שנערכת. הקהל שלה נשאר בתוך ההיקף של מי שכתב אותה, גם כשמנהל עורך אותה, ולכן הספירה נעשית בשמו.
   */
  async function preview(rawAudience, me, { text = '', messageId = null } = {}) {
    const prev = messageId != null ? await editable(me, messageId) : null;
    const { audience } = await cleanAudience(rawAudience, me, { prev });
    const author = prev && prev.created_by !== me.id ? prev.created_by : me.id;
    const { rows, names } = await currentAudience(audience, author, `${me.id}-${JSON.stringify(audience).length}`);
    return { audience, text: await audienceText(audience), count: rows.length, names: rows.slice(0, 60).map(s => names.get(s.id) ?? s.id).sort((a, b) => a.localeCompare(b, 'he')),
      missing: missingValues(text, rows), studentsOnly: await studentsOnlyCount(rows), ...(author !== me.id ? { author: prev.created_name ?? null } : {}) };
  }

  async function save(me, body) {
    const b = body && typeof body === 'object' ? body : {};
    const id = b.id != null ? Number(b.id) : null;
    const prev = id ? await editable(me, id) : null;
    const { title, body: text } = checkedText(b.title ?? prev?.title, b.body ?? prev?.body);
    if (b.tone !== undefined && !Object.hasOwn(TONE, b.tone)) throw fail(400, 'סוג ההודעה לא מוכר: info (הודעה), praise (מילה טובה) או warn (חשוב)');
    const tone = b.tone ?? prev?.tone ?? 'info';
    // task 4.4 (R1): every message is shown until "הבנתי". A frequency that is sent (an older screen, the connector) is accepted and
    // ignored. A new message is stored as until_dismissed; an edit leaves the column as it was, so an old "once" message does not come
    // back to whoever saw it before ONCE_SEEN_BEFORE (a later view waits for "הבנתי" whatever the column holds)
    const frequency = prev?.frequency ?? 'until_dismissed';
    if (b.who !== undefined && (!Array.isArray(b.who) || b.who.some(w => !Object.hasOwn(WHO, w)))) throw fail(400, 'מי רואה: parent (ההורים), student (התלמיד), או שניהם');
    const who = b.who !== undefined ? [...new Set(b.who)] : prev?.who ?? ['parent', 'student'];
    if (!who.length) throw fail(400, 'צריך לבחור מי רואה את ההודעה: ההורים, התלמיד, או שניהם');
    if (!prev && b.audience === undefined) throw fail(400, 'צריך לבחור למי ההודעה (audience). ההודעה לא נשמרה.');
    const { audience, dropped } = b.audience !== undefined ? await cleanAudience(b.audience, me, { prev }) : { audience: prev.audience, dropped: 0 };
    const date = (v, fallback) => { if (v === null) return null; if (v === undefined || v === '') return fallback; const d = new Date(v); if (Number.isNaN(d.getTime())) throw fail(400, 'תאריך לא תקין'); return d; };
    const startsAt = date(b.startsAt, prev?.starts_at ?? now()) ?? now();
    const endsAt = date(b.endsAt, prev?.ends_at ?? null);
    if (endsAt && endsAt <= startsAt) throw fail(400, 'מועד הסיום לפני מועד ההתחלה');
    const active = b.active !== undefined ? b.active === true : prev?.active ?? true;
    const reworded = !!prev && (title !== prev.title || text !== prev.body);
    let mid = id;
    if (prev) await db.query(`UPDATE portal_messages SET title = $2, body = $3, tone = $4, audience = $5, who = $6, frequency = $7, starts_at = $8, ends_at = $9, active = $10, updated_at = now(),
        content_changed_at = CASE WHEN $11 THEN now() ELSE content_changed_at END WHERE id = $1`,
      [id, title, text, tone, JSON.stringify(audience), who, frequency, startsAt, endsAt, active, reworded]);
    else mid = Number((await db.query('INSERT INTO portal_messages (title, body, tone, audience, who, frequency, starts_at, ends_at, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [title, text, tone, JSON.stringify(audience), who, frequency, startsAt, endsAt, active, me.id])).rows[0].id);
    await audit(db, { userId: me.id, action: prev ? 'portal.message_update' : 'portal.message_create', entity: 'portal_message', entityId: String(mid), after: { title, tone, frequency, who, audience: audience.kind, active } });
    // מה שנשמר בפועל חוזר בתשובה: למי (במילים) ולכמה תלמידים, כדי שמי ששמר דרך מחבר יראה מיד אם הקהל אינו מה שהתכוון
    const { rows } = await currentAudience(audience, prev?.created_by ?? me.id, `saved-${mid}`);
    return { ok: true, id: mid, audience, audienceText: await audienceText(audience), students: rows.length, who, frequency: 'until_dismissed', dropped, missing: missingValues(`${title}\n${text}`, rows), studentsOnly: await studentsOnlyCount(rows) };
  }

  async function remove(me, id) {
    const own = (await db.query('SELECT created_by FROM portal_messages WHERE id = $1 AND deleted_at IS NULL', [Number(id)])).rows[0];
    if (own && own.created_by !== me.id && !can(me, 'settings.manage')) throw fail(403, 'אפשר למחוק רק הודעה שאתה כתבת');
    const r = await db.query('UPDATE portal_messages SET deleted_at = now(), active = false WHERE id = $1 AND deleted_at IS NULL RETURNING title', [Number(id)]);
    if (!r.rows.length) throw fail(404, 'ההודעה לא נמצאה');
    await audit(db, { userId: me.id, action: 'portal.message_delete', entity: 'portal_message', entityId: String(id), before: { title: r.rows[0].title } });
    return { ok: true };
  }

  /** אדמין לוקח אליו הודעה (למשל כשהכותב שלה כבר אינו משתמש פעיל, ולכן היא לא מוצגת לאף אחד). מעכשיו הקהל שלה לפי ההיקף שלו. */
  async function takeOver(me, id) {
    if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
    const r = await db.query('UPDATE portal_messages SET created_by = $2, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING title', [Number(id), me.id]);
    if (!r.rows.length) throw fail(404, 'ההודעה לא נמצאה');
    await audit(db, { userId: me.id, action: 'portal.message_take', entity: 'portal_message', entityId: String(id), after: { title: r.rows[0].title } });
    return { ok: true };
  }

  /** "להציג שוב לכולם": הרישום של מי שראה נמחק, וההודעה מוצגת שוב גם למי שכבר ראה או סגר אותה (למשל אחרי שהנוסח תוקן) */
  async function showAgain(me, id) {
    const m = await editable(me, id);
    const n = (await db.query('DELETE FROM portal_message_seen WHERE message_id = $1 RETURNING viewer', [m.id])).rows.length;
    await db.query('UPDATE portal_messages SET updated_at = now(), content_changed_at = NULL WHERE id = $1', [m.id]);
    await audit(db, { userId: me.id, action: 'portal.message_reshow', entity: 'portal_message', entityId: String(m.id), after: { title: m.title, cleared: n } });
    return { ok: true, cleared: n };
  }

  /** אישור קריאה: מי ראה את ההודעה, מתי, כמה פעמים, ואם סגר אותה. עד 1,000 שורות, עם המספר הכולל. */
  async function receipts(id, me) {
    const m = (await db.query('SELECT * FROM portal_messages WHERE id = $1', [Number(id)])).rows[0];
    if (!m) throw fail(404, 'ההודעה לא נמצאה');
    if (m.created_by !== me.id && !can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
    const total = (await db.query('SELECT count(*)::int AS n FROM portal_message_seen WHERE message_id = $1', [m.id])).rows[0].n;
    const rows = (await db.query(`SELECT r.*, s.first_name, s.last_name FROM portal_message_seen r LEFT JOIN students s ON s.id = r.student_id WHERE r.message_id = $1 ORDER BY r.first_seen_at DESC LIMIT 1000`, [m.id])).rows;
    const edited = m.content_changed_at ? new Date(m.content_changed_at) : null;
    const ph = placeholdersOf((await cacheFor(db).students(SYSTEM, { tests: true })).find(x => x.id === rows[0]?.student_id));
    return { message: shape(m), exampleTitle: rows.length ? fillTemplate(m.title, ph) : m.title.replace(/[{}]/g, ''), total, more: total > rows.length,
      seen: rows.map(r => ({ viewer: r.viewer, studentId: r.student_id, studentName: r.first_name ? `${r.first_name} ${r.last_name}` : '', firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, views: r.views, dismissedAt: r.dismissed_at,
        beforeEdit: !!edited && new Date(r.last_seen_at) < edited })) };
  }

  /**
   * ההודעות האוטומטיות של האזור האישי הישן, כהודעות מושהות שהאדמין קורא ומפעיל אחת אחת (B30, Q11): מילה טובה למי שנוכח
   * ביותר מ־85%, תזכורת למי שאין לו טלפון אמריקאי, והתראה על נוכחות נמוכה (מתחת ל־15%, רק בקבוצות הנוכחיות). הנוסח הוא
   * של האזור האישי הישן (git main:public/app.mjs); את ההתראה מפעילים רק בנוסח שההנהלה אישרה. הודעה שכבר נוצרה לא נוצרת שוב.
   * currentGroups: הקבוצות שאינן "בוגרי קבוצה" (להתראה), או null כשאין דרך לדעת.
   */
  async function createLegacyNotices(me, { currentGroups = null } = {}) {
    const year = { kind: 'year' };
    const notices = [
      { key: 'praise', title: 'כל הכבוד על שמירת הסדרים', body: '{שם}\nבנכם שיחי׳ מקפיד היטב על שמירת הסדרים. כל הכבוד, המשך כך ביתר שאת וביתר עוז!', tone: 'praise',
        filter: { op: 'and', rules: [{ field: 'attendance', cmp: 'gt', value: 85, period: year }] } },
      { key: 'phone', title: 'עדכון מספר טלפון', body: '{שם}\nמספר הטלפון האמריקאי של בנכם שיחי׳ עדיין לא מעודכן. אפשר לעדכן אותו בלשונית "פרטים".', tone: 'info',
        filter: { op: 'and', rules: [{ field: 'hasPhone', value: false }] } },
      { key: 'low', title: 'הודעה מהנהלת הישיבה', body: '{שם}\nעל בנכם שיחי׳ לחזק את ההקפדה בשמירת סדרי הישיבה. לתשומת ליבכם, בעזה״י בימים הקרובים הנהלת הישיבה תדון אילו תלמידים יוכלו להמשיך בישיבה אחרי ה׳ טבת. הנוכחות בסדרים תהיה אחד השיקולים המרכזיים שיילקחו בחשבון.', tone: 'warn',
        filter: { op: 'and', rules: [{ field: 'attendance', cmp: 'lt', value: 15, period: year }, ...(currentGroups?.length ? [{ field: 'group', cmp: 'in', values: currentGroups }] : [])] } },
    ];
    const existing = new Set((await db.query('SELECT title FROM portal_messages WHERE deleted_at IS NULL')).rows.map(r => r.title));
    const out = [];
    for (const n of notices) {
      if (existing.has(n.title)) { out.push({ key: n.key, title: n.title, created: false }); continue; }
      const r = await save(me, { title: n.title, body: n.body, tone: n.tone, who: ['parent'], audience: { kind: 'filter', filter: n.filter }, active: false });
      out.push({ key: n.key, title: n.title, created: true, id: r.id, students: r.students, audienceText: r.audienceText });
    }
    return { ok: true, notices: out };
  }

  return { forViewer, markSeen, dismiss, list, preview, save, remove, takeOver, showAgain, receipts, createLegacyNotices };
}
