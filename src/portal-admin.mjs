// האזור האישי מתוך מערכת הרישום: המודולים שלו (עריכות, הודעות, התראות), והנתיבים של המסך "האזור האישי" בניהול.
// כל מה שהאזור האישי עושה נשלט ונראה מכאן: פתוח / פיילוט / סגור, מה מוצג, חסימות, עריכות שממתינות לאישור,
// הודעות להורים (עם אישור קריאה), התראות, יומן הפעילות, ו"תצוגה כהורה".
// Round 22 (docs/decisions.md): no requests for approval from the portal; a parent or a student who needs one turns to the
// mashgiach. Their code is gone; the old tables (portal_requests, bot_requests) stay as they are.
import { audit, loadPrincipal, displayNames } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { newId, sha256 } from './security.mjs';
import { cacheFor } from './cache.mjs';
import { formatPhone } from './phones.mjs';
import { portalSettings, savePortalSettings, staffSettingsView, viewerKey, OPEN_STATES, SECTIONS, SECTION_HINTS, FREQUENCIES, CHANNELS, CONTACT_ROLE_MAX, CLEARS_WAIT } from './portal-settings.mjs';
import { portalProfile, FLAG_LABEL, EDIT_FIELDS, EDITOR_ROLE_KEYS } from './portal-profile.mjs';
import { EDITOR_ROLES } from '../public/contact-checks.mjs';
import { portalMessages, FREQUENCY, TONE, WHO, AUDIENCE, MESSAGE_PLACEHOLDERS } from './portal-messages.mjs';
import { portalNotify } from './portal-notify.mjs';
import { familyStudents, phoneKey, normalizeEmail, phonesIn, keysOfNumber, comparablePhone } from './portal-core.mjs';
import { alumniGroups } from './portal-settings.mjs';
import { hebrewRange } from './portal-card.mjs';
import { portalLegacy } from './portal-legacy.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
// round 22: no "request" mode (requests for approval are gone). A saved "request" block stays in the table, is never shown,
// counted or offered, and does nothing.
const BLOCK_MODES = { access: 'כניסה לאזור האישי', edit: 'עריכת פרטים' };
const BLOCK_MODE_KEYS = Object.keys(BLOCK_MODES);
// the activity log still names the requests for approval of before round 22
const REQUEST_STATUS = { scheduled: 'תישלח למשגיח בצאת השבת או החג', open: 'ממתינה לתשובת המשגיח', approved: 'אושרה', declined: 'לא אושרה', expired: 'לא נענתה', cancelled: 'בוטלה',
  failed: 'לא נשלחה. נא לפנות למשגיח', revoked: 'אושרה ובוטלה' };
// "תמונה" ו"הודעה" אינן כאן: שום דבר לא רושם אותן, ולכן אין טעם לסנן לפיהן
const ACTION_LABEL = { login: 'כניסה', logout: 'יציאה', card: 'פתיחת הכרטיס', document: 'מסמך', report: 'הורדת סיכום נוכחות', edit: 'עריכת פרטים', request: 'בקשה לאישור', subscription: 'הגדרת סיכום נוכחות', denied: 'כניסה שנדחתה', 'code-sms': 'קוד כניסה ב־SMS נשלח מכאן (מספר ישראלי)' };
const ROLE_LABEL = { parent: 'הורה', student: 'תלמיד', staff: 'צוות', father: 'אב', mother: 'אם', unknown: 'לא מזוהה' };
const FIELD_LABEL = Object.fromEntries(EDIT_FIELDS.map(f => [f.key, f.label]));
const METHOD_TEXT = { email: 'עם קוד במייל', sms: 'עם קוד בסמס', preview: 'מ"תצוגה כהורה" במערכת הרישום' };
const DENIED_TEXT = { unknown: 'הכתובת אינה רשומה בכרטיס של אף תלמיד', closed: 'האזור האישי סגור', pilot: 'הכתובת אינה ברשימת הפיילוט', blocked: 'הכניסה חסומה לחשבון הזה', 'sms-off': 'כניסה בקוד בסמס כבויה',
  suspended: 'התלמיד מושהה', 'group-off': 'הקבוצה של התלמיד סגורה להורים' };
const REPORT_KIND = { daily: 'יומי', weekly: 'שבועי', monthly: 'חודשי', custom: 'לתקופה שנבחרה' };
const EDIT_STATUS_TEXT = { applied: 'נשמר', pending: 'ממתין לאישור', none: 'לא נשמר דבר' };
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const joined = items => items.filter(Boolean).join(', ');

/** שורה ביומן הפעילות כמשפט בעברית, עם תאריכים עבריים ושם המסמך (במקום הפרטים הגולמיים) */
function activityText(a, docTitle) {
  const d = a.detail && typeof a.detail === 'object' ? a.detail : {};
  const fields = arr => joined((Array.isArray(arr) ? arr : []).map(k => FIELD_LABEL[k] ?? k));
  switch (a.action) {
    case 'login': return `נכנס ${METHOD_TEXT[d.method] ?? ''}`.trim();
    case 'logout': return 'יצא מהאזור האישי';
    case 'card': return 'פתח את הכרטיס';
    case 'document': return `${d.download ? 'הוריד' : 'פתח'} את המסמך ${docTitle ? `"${docTitle}"` : '(המסמך כבר אינו קיים)'}`;
    case 'report': return `הוריד סיכום נוכחות ${REPORT_KIND[d.kind] ?? ''}${ISO_DAY.test(d.from ?? '') && ISO_DAY.test(d.to ?? '') ? `, ${hebrewRange(d.from, d.to)}` : ''}`;
    case 'edit': {
      const what = fields(d.fields);
      const parts = [what ? `ביקש עדכון: ${what}` : d.photo ? 'העלה תמונה' : 'ביקש עדכון', what && d.photo ? 'ותמונה' : null].filter(Boolean).join(' ');
      const rejected = fields(d.rejected);
      return `${parts} (${EDIT_STATUS_TEXT[d.status] ?? d.status ?? ''}${rejected ? `; לא התקבלו: ${rejected}` : ''})`;
    }
    case 'request': return d.cancelled ? 'ביטל בקשה לאישור' : `ביקש אישור (${REQUEST_STATUS[d.status] ?? d.status ?? ''})${d.delivered === false ? '. לא נמסרה לאף משגיח, ונשלחה לכתובת הגיבוי' : ''}`;
    case 'subscription': return d.frequency === 'off' ? 'ביטל את סיכום הנוכחות' : `בחר סיכום נוכחות ${FREQUENCIES[d.frequency] ?? ''}${Array.isArray(d.channels) && d.channels.length ? ` (${joined(d.channels.map(c => CHANNELS[c] ?? c))})` : ''}`;
    case 'denied': return `כניסה נדחתה: ${DENIED_TEXT[d.reason] ?? 'סיבה לא ידועה'}`;
    default: return ACTION_LABEL[a.action] ?? a.action;
  }
}

/**
 * @param {{ db: any, cipher: any, transports?: any, whatsapp?: () => any, mail?: any, routes?: Record<string, Function>, now?: () => Date, calendar?: any }} deps
 */
export function portalModule({ db, cipher, transports = {}, whatsapp = () => null, mail = null, routes: appRoutes = {}, now = () => new Date(), calendar = null }) {
  const profile = portalProfile({ db, transports, now, calendar });
  const messages = portalMessages({ db, now });
  const notify = portalNotify({ db, cipher, transports, whatsapp, now, calendar });
  const legacy = portalLegacy({ db });

  /** התלמיד, אם המשתמש רשאי לראות אותו */
  async function studentFor(me, id) {
    need(me, 'students.view_full');
    const s = (await db.query('SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.phone_alt, s.group_id, ARRAY(SELECT class_id FROM class_members m WHERE m.student_id = s.id) AS class_ids FROM students s WHERE s.id = $1 AND s.deleted_at IS NULL', [String(id ?? '')])).rows[0];
    if (!s || !canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.class_ids ?? [] })) throw fail(404, 'התלמיד לא נמצא');
    return s;
  }
  /** מזהי התלמידים שבהיקף של המשתמש, לסינון במסד לפני ההגבלה של הרשימות (B92) */
  // round 22: tests = include test groups' students (one student picked, or a log); otherwise a list leaves them out (src/test-groups.mjs)
  const scopeIds = async (me, tests = false) => [...new Set((await cacheFor(db).students(me, tests ? { tests: true } : {})).map(s => s.id))];
  /**
   * החשבונות שנכנסים לתיק של תלמיד, כמו שהם נשמרים בחסימות: המיילים של ההורים ושל התלמיד, הטלפון שלו, ולפי ההגדרות
   * (סבב 12, R19) גם הטלפון הנוסף שלו (login.extraContacts) והטלפונים של ההורים (login.parentPhones), כמו ב־portal-core.mjs.
   */
  async function accountsList(s) {
    const settings = await portalSettings(db);
    const extra = settings.login.extraContacts !== false, parents = settings.login.parentPhones !== false;
    const fams = (await db.query('SELECT f.father_name, f.mother_name, f.father_email, f.mother_email, f.father_phone, f.mother_phone, f.parents_phone_alt FROM student_families sf JOIN families f ON f.id = sf.family_id WHERE sf.student_id = $1', [s.id])).rows;
    const out = [];
    const seen = new Set();
    const add = a => { if (!a.viewer || seen.has(a.viewer)) return; seen.add(a.viewer); out.push(a); };
    // round 22: each number of a field on its own (a field may hold a few), so one of them can be blocked alone. keys: every key
    // that number may be saved under (the blocks keep viewerKey); e164: to find it on the card as it is (a foreign number too)
    const phone = (value, who, label) => { for (const one of phonesIn(value)) add({ viewer: phoneKey(one), kind: 'phone', who, label, text: formatPhone(one), e164: comparablePhone(one) || null, keys: keysOfNumber(one) }); };
    for (const f of fams) {
      add({ viewer: normalizeEmail(f.father_email), kind: 'email', who: 'father', label: `האב${f.father_name ? ` (${f.father_name})` : ''}` });
      add({ viewer: normalizeEmail(f.mother_email), kind: 'email', who: 'mother', label: `האם${f.mother_name ? ` (${f.mother_name})` : ''}` });
      if (parents) {
        phone(f.father_phone, 'father', `האב${f.father_name ? ` (${f.father_name})` : ''} (קוד בסמס)`);
        phone(f.mother_phone, 'mother', `האם${f.mother_name ? ` (${f.mother_name})` : ''} (קוד בסמס)`);
        if (extra) phone(f.parents_phone_alt, 'parents', 'טלפון נוסף של ההורים (קוד בסמס)');
      }
    }
    add({ viewer: normalizeEmail(s.email), kind: 'email', who: 'student', label: 'התלמיד (מייל)' });
    phone(s.phone, 'student', 'התלמיד (קוד בסמס)');
    if (extra) phone(s.phone_alt, 'student', 'התלמיד, טלפון נוסף (קוד בסמס)');
    return out;
  }
  const accountsOf = async s => new Set((await accountsList(s)).flatMap(a => [a.viewer, ...(a.keys ?? [])]));

  const routes = {
    /** כל מה שהמסך "האזור האישי" צריך בפתיחה: ההגדרות, התוויות והמספרים */
    'GET /api/portal/overview': async ({ me }) => {
      need(me, 'settings.manage');
      const settings = await portalSettings(db);
      const n = async sql => Number((await db.query(sql)).rows[0].n);
      return {
        settings: staffSettingsView(settings),
        groups: (await db.query('SELECT id, name FROM registration_groups ORDER BY sort_order, name')).rows.map(g => ({ id: g.id, name: g.name })),
        classes: (await db.query('SELECT id, name FROM classes WHERE is_active ORDER BY name')).rows.map(c => ({ id: c.id, name: c.name })),
        labels: { open: OPEN_STATES, sections: SECTIONS, sectionHints: SECTION_HINTS, frequencies: FREQUENCIES, channels: CHANNELS, blockModes: BLOCK_MODES, messageFrequency: FREQUENCY, tone: TONE, who: WHO, audience: AUDIENCE, flags: FLAG_LABEL,
          placeholders: MESSAGE_PLACEHOLDERS, contactRoleMax: CONTACT_ROLE_MAX, clearsWait: CLEARS_WAIT },
        counts: {
          pendingEdits: await n("SELECT count(*)::int AS n FROM portal_edits WHERE status = 'pending'"),
          loginsToday: await n("SELECT count(DISTINCT viewer)::int AS n FROM portal_activity WHERE action = 'login' AND at > now() - interval '1 day'"),
          loginsWeek: await n("SELECT count(DISTINCT viewer)::int AS n FROM portal_activity WHERE action = 'login' AND at > now() - interval '7 days'"),
          liveMessages: await n('SELECT count(*)::int AS n FROM portal_messages WHERE deleted_at IS NULL AND active AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())'),
          subscriptions: await n("SELECT count(*)::int AS n FROM portal_subscriptions WHERE frequency <> 'off'"),
          blocks: await n(`SELECT count(*)::int AS n FROM portal_blocks WHERE mode IN (${BLOCK_MODE_KEYS.map(k => `'${k}'`).join(', ')})`),
        },
        portalKey: !!process.env.RISHUM_PORTAL_TOKEN,
      };
    },
    /**
     * לפני שמדליקים כניסה בסמס: מספרי טלפון של תלמידים שרשומים אצל יותר מתלמיד אחד, או ששווים לטלפון של הורה.
     * הסמס מכניס "כתלמיד" את מי שמחזיק במספר, ולכן מספר כזה פותח תיק לאדם הלא נכון. תלמידים פעילים, בניסיון ומושהים (כל מי שנכנס).
     */
    'GET /api/portal/phone-check': async ({ me }) => {
      need(me, 'settings.manage');
      // הפלאפון והפלאפון הנוסף של כל תלמיד (גם הנוסף פותח כניסה, R19)
      const rows = (await db.query(`SELECT s.id, s.first_name, s.last_name, s.phone, s.phone_alt FROM students s WHERE s.deleted_at IS NULL
        AND (NULLIF(btrim(s.phone), '') IS NOT NULL OR NULLIF(btrim(s.phone_alt), '') IS NOT NULL)
        AND COALESCE((SELECT p.status FROM student_status_periods p WHERE p.student_id = s.id AND p.starts_on <= CURRENT_DATE ORDER BY p.starts_on DESC, p.id DESC LIMIT 1), 'active') IN ('active', 'trial', 'suspended')`)).rows;
      const byPhone = new Map();
      // round 22: each number of a field on its own, and in one form (05X… and +9725… are the same number)
      const keyOf = one => comparablePhone(one) || phoneKey(one);
      const add = (s, value, field) => { for (const raw of phonesIn(value)) { const k = keyOf(raw); if (!byPhone.has(k)) byPhone.set(k, []); if (!byPhone.get(k).some(x => x.s.id === s.id)) byPhone.get(k).push({ s, raw, field }); } };
      for (const s of rows) { add(s, s.phone, 'פלאפון'); add(s, s.phone_alt, 'פלאפון נוסף'); }
      const name = s => `${s.first_name} ${s.last_name}`;
      const shared = [...byPhone].filter(([, list]) => list.length > 1).map(([, list]) => ({ phone: formatPhone(list[0].raw), students: list.map(x => ({ id: x.s.id, name: name(x.s), field: x.field })) }));
      const parents = (await db.query(`SELECT sf.student_id, s.first_name, s.last_name, f.father_phone, f.mother_phone, f.parents_phone_alt FROM student_families sf
        JOIN families f ON f.id = sf.family_id JOIN students s ON s.id = sf.student_id AND s.deleted_at IS NULL`)).rows;
      const WHO = { father_phone: 'טלפון האב', mother_phone: 'טלפון האם', parents_phone_alt: 'טלפון נוסף של ההורים' };
      const parent = [];
      for (const f of parents) {
        for (const col of Object.keys(WHO)) {
          for (const x of phonesIn(f[col]).flatMap(one => byPhone.get(keyOf(one)) ?? [])) parent.push({ phone: formatPhone(x.raw), student: { id: x.s.id, name: name(x.s) }, studentField: x.field, of: { id: f.student_id, name: `${f.first_name} ${f.last_name}` }, field: WHO[col] });
        }
      }
      return { checked: byPhone.size, shared, parent };
    },
    /** שמירה של מה שנשלח בלבד. ערך לא תקין: 400 עם הסבר, ושום דבר לא נשמר. pilotAdd / pilotRemove: הוספה והסרה ברשימת הפיילוט. */
    'POST /api/portal/settings': async ({ me, body }) => {
      need(me, 'settings.manage');
      return { ok: true, settings: staffSettingsView(await savePortalSettings(db, me, body.settings ?? body)) };
    },

    // ===== עריכות פרטים =====
    /** status: pending / applied / rejected / reverted (בלי: הכל). before: להמשך ("עוד"), המזהה האחרון שהתקבל. רק תלמידים שבהיקף, מסונן לפני ההגבלה. */
    /**
     * The tab "עריכות פרטים". status, student, before, and who (task 4.7: student / father / mother / parent / staff / unknown).
     * The addresses of who made an edit only for whoever may see contact details (students.view_full).
     */
    'GET /api/portal/edits': async ({ me, url }) => {
      need(me, 'students.edit');
      const status = ['pending', 'applied', 'rejected', 'reverted'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : null;
      const who = EDITOR_ROLE_KEYS.includes(url.searchParams.get('who')) ? url.searchParams.get('who') : null;
      // edits imported from the old portal before migration 057 get their "who and when" now, once (read only from the old tables)
      await legacy.completeImported().catch(error => console.error('portal legacy complete', error.message));
      const limit = 100;
      const rows = await profile.list({ status, who, studentId: url.searchParams.get('student') || null, studentIds: await scopeIds(me, !!url.searchParams.get('student')), beforeId: Number(url.searchParams.get('before')) || null, limit,
        contacts: can(me, 'students.view_full') });
      return { edits: rows, flags: FLAG_LABEL, roles: EDITOR_ROLES.map(([key, label]) => ({ key, label })), more: rows.length === limit };
    },
    /**
     * אישור, דחייה או שחזור של עריכה. body: { id, decision: approve | reject | revert, note, force }.
     * אישור של פרט ששונה בכרטיס מאז שההורה ביקש: { ok: false, conflict: true, message, conflicts: [{ field, label, from, current, to }] }
     * (תשובה רגילה, כדי שהרשימה תגיע למסך ולמחבר כמו שהיא), ושום דבר לא נשמר; force: true מאשר בכל זאת.
     */
    'POST /api/portal/edits/decide': async ({ me, body }) => {
      need(me, 'students.edit');
      const e = (await db.query('SELECT student_id FROM portal_edits WHERE id = $1', [Number(body.id)])).rows[0];
      if (!e) throw fail(404, 'העריכה לא נמצאה');
      await studentFor(me, e.student_id);
      if (body.decision === 'approve') {
        try { return await profile.approve(me, body.id, { force: body.force === true }); }
        catch (error) { if (error.status === 409 && Array.isArray(error.conflicts)) return { ok: false, conflict: true, message: error.message, conflicts: error.conflicts }; throw error; }
      }
      if (body.decision === 'reject') return profile.reject(me, body.id, body.note);
      if (body.decision === 'revert') return profile.revert(me, body.id);
      throw fail(400, 'החלטה לא מוכרת');
    },
    'GET /api/portal/edits/photo': async ({ me, url }) => {
      need(me, 'students.edit');
      const e = (await db.query('SELECT student_id FROM portal_edits WHERE id = $1', [Number(url.searchParams.get('id'))])).rows[0];
      if (!e) throw fail(404, 'העריכה לא נמצאה');
      await studentFor(me, e.student_id);
      return profile.photoOf(url.searchParams.get('id'), url.searchParams.get('which') === 'prev' ? 'prev' : 'new');
    },

    // ===== הודעות להורים =====
    'GET /api/portal/messages': async ({ me }) => {
      need(me, 'messages.send');
      const all = await messages.list();
      return { messages: can(me, 'settings.manage') ? all : all.filter(m => m.createdById === me.id), canManage: can(me, 'settings.manage'),
        labels: { frequency: FREQUENCY, tone: TONE, who: WHO, audience: AUDIENCE, placeholders: MESSAGE_PLACEHOLDERS } };
    },
    /** כמה תלמידים (ומי) נכללים בקהל, לפני השמירה. body: { audience, text (הכותרת והתוכן: לכמה חסר ערך למה ששולב), id (הודעה שנערכת) } */
    'POST /api/portal/messages/preview': async ({ me, body }) => {
      need(me, 'messages.send');
      return messages.preview(body.audience, me, { text: String(body.text ?? '').slice(0, 4000), messageId: body.id ?? null });
    },
    /**
     * הודעה חדשה או עדכון. body: { id, title, body, tone, audience, who, startsAt, endsAt, active } (frequency: ignored, task 4.4).
     * בהודעה חדשה audience חובה; קהל או סוג שאינם מוכרים: 400. התשובה אומרת למי נשמרה (audienceText) ולכמה תלמידים (students).
     */
    'POST /api/portal/messages/save': async ({ me, body }) => {
      need(me, 'messages.send');
      return messages.save(me, body);
    },
    'POST /api/portal/messages/delete': async ({ me, body }) => {
      need(me, 'messages.send');
      return messages.remove(me, body.id);
    },
    /** אדמין לוקח אליו הודעה של כותב שכבר אינו משתמש פעיל (ההודעה חוזרת להיות מוצגת, בהיקף שלו). body: { id } */
    'POST /api/portal/messages/take': async ({ me, body }) => {
      need(me, 'messages.send');
      return messages.takeOver(me, body.id);
    },
    /** "להציג שוב לכולם": מי שכבר ראה או סגר את ההודעה יראה אותה שוב (למשל אחרי תיקון בנוסח). body: { id } */
    'POST /api/portal/messages/reshow': async ({ me, body }) => {
      need(me, 'messages.send');
      return messages.showAgain(me, body.id);
    },
    /** ההודעות האוטומטיות של האזור האישי הישן (מילה טובה, תזכורת טלפון, נוכחות נמוכה), כהודעות מושהות לקריאה והפעלה */
    'POST /api/portal/messages/legacy-notices': async ({ me }) => {
      need(me, 'settings.manage');
      const off = new Set([...(await portalSettings(db)).login.parentsOffGroups, ...(await alumniGroups(db)).map(g => g.id)]);
      const current = (await db.query('SELECT id FROM registration_groups')).rows.map(g => g.id).filter(id => !off.has(id));
      return messages.createLegacyNotices(me, { currentGroups: off.size ? current : null });
    },
    'GET /api/portal/messages/receipts': async ({ me, url }) => {
      need(me, 'messages.send');
      return messages.receipts(url.searchParams.get('id'), me);
    },

    // ===== חסימות =====
    'GET /api/portal/blocks': async ({ me }) => {
      need(me, 'settings.manage');
      // only the modes that exist (an old "request" block stays in the table and is not listed)
      const rows = (await db.query('SELECT b.*, s.first_name, s.last_name, s.deleted_at AS student_deleted, u.display_name AS by_name FROM portal_blocks b LEFT JOIN students s ON s.id = b.student_id LEFT JOIN users u ON u.id = b.created_by WHERE b.mode = ANY($1::text[]) ORDER BY b.created_at DESC LIMIT 500', [BLOCK_MODE_KEYS])).rows;
      return { blocks: rows.map(b => ({ id: Number(b.id), studentId: b.student_id, studentName: b.first_name ? `${b.first_name} ${b.last_name}` : '', studentDeleted: !b.first_name || !!b.student_deleted,
        viewer: b.viewer || null, mode: b.mode, modeText: BLOCK_MODES[b.mode], note: b.note, by: b.by_name ?? b.created_by, at: b.created_at })), modes: BLOCK_MODES };
    },
    /**
     * חסימה או שחרור. body: { studentId, viewer (ריק = כל התיק), mode: access | edit, blocked, note }.
     * חשבון אחד חייב להיות אחד החשבונות של התיק (מייל של הורה או של התלמיד, או הטלפון שלו): טעות הקלדה לא נשמרת כחסימה שלא עושה כלום.
     * שחרור של חסימה של תלמיד שנמחק מאז: מותר, כדי שהשורה לא תישאר ברשימה לתמיד.
     */
    'POST /api/portal/blocks': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (!Object.hasOwn(BLOCK_MODES, body.mode)) throw fail(400, 'סוג חסימה לא מוכר');
      const viewer = body.viewer ? viewerKey(body.viewer) : '';
      if (body.viewer && !viewer) throw fail(400, 'כתובת המייל או הטלפון לא תקינים');
      if (body.blocked === false) {
        const gone = !(await db.query('SELECT 1 FROM students WHERE id = $1 AND deleted_at IS NULL', [String(body.studentId ?? '')])).rows.length;
        const sid = gone ? String(body.studentId ?? '') : (await studentFor(me, body.studentId)).id;
        const r = await db.query('DELETE FROM portal_blocks WHERE student_id = $1 AND viewer = $2 AND mode = $3 RETURNING id', [sid, viewer, body.mode]);
        if (gone && !r.rows.length) throw fail(404, 'החסימה לא נמצאה');
        await audit(db, { userId: me.id, action: 'portal.unblock', entity: 'student', entityId: sid, after: { mode: body.mode, account: viewer ? 'one' : 'all' } });
        return { ok: true };
      }
      const s = await studentFor(me, body.studentId);
      if (viewer && !(await accountsOf(s)).has(viewer)) throw fail(400, 'הכתובת הזו אינה אחד החשבונות של התיק (מייל של אחד ההורים או של התלמיד, או הפלאפון של התלמיד). כדי לחסום את כל התיק, השאירו את השדה ריק.');
      await db.query('INSERT INTO portal_blocks (student_id, viewer, mode, note, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (student_id, viewer, mode) DO UPDATE SET note = EXCLUDED.note', [s.id, viewer, body.mode, String(body.note ?? '').trim().slice(0, 200) || null, me.id]);
      await audit(db, { userId: me.id, action: 'portal.block', entity: 'student', entityId: s.id, after: { mode: body.mode, account: viewer ? 'one' : 'all' } });
      return { ok: true };
    },

    // ===== מעבר מהאזור האישי הישן (חד פעמי) =====
    /** מה עוד לא עבר מהאזור האישי הישן. לכל עריכה גם מי ערך (לפי הכרטיס), מתי וההחלטה שם; הכתובת רק למי שרואה פרטי קשר. */
    'GET /api/portal/legacy': async ({ me }) => {
      need(me, 'settings.manage');
      return legacy.report({ contacts: can(me, 'students.view_full') });
    },
    /** body: { extraIds: מזהי התלמידים שברשימת "משפחות חסומות" של האזור האישי הישן (PORTAL_FAMILY_RESTRICTED_IDS) } */
    'POST /api/portal/legacy/import-blocks': async ({ me, body }) => {
      need(me, 'settings.manage');
      return legacy.importBlocks(me, { extraIds: body.extraIds ?? [] });
    },
    /** עריכות שנשמרו באזור האישי הישן (שהצוות השאיר שם, או שלא נבדקו) נכנסות כעריכות שממתינות לאישור */
    'POST /api/portal/legacy/import-edits': async ({ me }) => {
      need(me, 'settings.manage');
      return legacy.importEdits(me, profile);
    },
    /** תמונות שיש רק באזור האישי הישן נכנסות כתמונת התלמיד, רק לתלמיד שאין לו תמונה כאן */
    'POST /api/portal/legacy/import-photos': async ({ me }) => {
      need(me, 'settings.manage');
      return legacy.importPhotos(me);
    },

    // ===== יומן הפעילות =====
    /**
     * viewer: חלק מכתובת מייל או מטלפון (לא רק כתובת שלמה). איש צוות עם היקף מוגבל רואה רק שורות של תלמידים שבהיקף שלו
     * (ולא ניסיונות כניסה בלי תלמיד). כל שורה: text, משפט בעברית עם תאריכים עבריים ושם המסמך.
     */
    'GET /api/portal/activity': async ({ me, url }) => {
      need(me, 'audit.view');
      const p = url.searchParams;
      const before = Number(p.get('before')) || null;
      const who = String(p.get('viewer') ?? '').trim().toLowerCase().slice(0, 120);
      const digits = /^[\d\s()+.-]+$/.test(who) ? who.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '') : '';
      if (who && !digits && who.length < 2) throw fail(400, 'כדי לחפש לפי כתובת צריך לפחות שני תווים');
      const pattern = who ? `%${(digits || who).replace(/[\\%_]/g, c => `\\${c}`)}%` : null;
      const all = (await scopeIds(me, true)).length === new Set((await db.query('SELECT id FROM students WHERE deleted_at IS NULL')).rows.map(r => r.id)).size;
      const ids = all ? null : await scopeIds(me, true);   // the activity log is a log: every student in scope
      const rows = (await db.query(`SELECT a.*, s.first_name, s.last_name FROM portal_activity a LEFT JOIN students s ON s.id = a.student_id
        WHERE ($1::text IS NULL OR a.student_id = $1) AND ($2::text IS NULL OR a.viewer LIKE $2) AND ($3::text IS NULL OR a.action = $3) AND ($4::bigint IS NULL OR a.id < $4)
          AND ($5::text[] IS NULL OR a.student_id = ANY($5::text[]))
        ORDER BY a.id DESC LIMIT 100`, [p.get('student') || null, pattern, Object.hasOwn(ACTION_LABEL, p.get('action')) ? p.get('action') : null, before, ids])).rows;
      const docIds = [...new Set(rows.filter(a => a.action === 'document' && a.detail?.id).map(a => String(a.detail.id)))];
      const titles = new Map(docIds.length ? (await db.query('SELECT id, title FROM documents WHERE id = ANY($1::text[])', [docIds])).rows.map(d => [String(d.id), d.title]) : []);
      return { rows: rows.map(a => ({ id: Number(a.id), at: a.at, viewer: a.viewer_kind === 'phone' ? formatPhone(a.viewer) : a.viewer, viewerKind: a.viewer_kind, role: a.role, roleText: ROLE_LABEL[a.role] ?? a.role,
        studentId: a.student_id, studentName: a.first_name ? `${a.first_name} ${a.last_name}` : '', action: a.action, actionText: ACTION_LABEL[a.action] ?? a.action,
        text: activityText(a, a.action === 'document' ? titles.get(String(a.detail?.id ?? '')) : null), detail: a.detail })), actions: ACTION_LABEL, more: rows.length === 100 };
    },

    // ===== התראות =====
    'GET /api/portal/notifications': async ({ me }) => {
      need(me, 'settings.manage');
      return notify.overview();
    },
    /**
     * השבוע שהוכן לשליחה ומחכה לאישור של האדמין (notifications.requireApproval), או התוצאה של האחרון:
     * { batch: null | { id (התאריך בניו יורק), period: { from, to, text }, preparedAt, total, emails, whatsapps, studentCopies, withMonthly, skipped, status, items }, requireApproval }
     */
    'GET /api/portal/notifications/batch': async ({ me }) => {
      need(me, 'settings.manage');
      const settings = await portalSettings(db);
      return { batch: typeof notify.pendingBatch === 'function' ? await notify.pendingBatch() : null, requireApproval: settings.notifications.requireApproval, enabled: settings.notifications.enabled };
    },
    /** אישור השבוע שהוכן: נשלח בקצב שבהגדרות (מיילים בדקה). body: { id } */
    'POST /api/portal/notifications/batch/approve': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (typeof notify.approveBatch !== 'function') throw fail(503, 'אישור של שבוע שהוכן עדיין לא זמין. נסו שוב מאוחר יותר.');
      return notify.approveBatch(me, String(body.id ?? ''));                 // נרשם ביומן שם
    },
    /** ביטול השבוע שהוכן: הוא לא יישלח. body: { id } */
    'POST /api/portal/notifications/batch/cancel': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (typeof notify.cancelBatch !== 'function') throw fail(503, 'ביטול של שבוע שהוכן עדיין לא זמין. נסו שוב מאוחר יותר.');
      return notify.cancelBatch(me, String(body.id ?? ''));                  // נרשם ביומן שם
    },
    /** סיכום אחד מתוך השבוע שהוכן, כדי לראות אותו לפני האישור. ?id=<מזהה השליחה> */
    'GET /api/portal/notifications/batch/pdf': async ({ me, url }) => {
      need(me, 'settings.manage');
      if (typeof notify.batchPdf !== 'function') throw fail(404, 'הסיכום לא נמצא');
      const r = await notify.batchPdf(Number(url.searchParams.get('id')));
      if (!r?.pdf) throw fail(404, 'הסיכום לא נמצא');
      return { raw: r.pdf, type: 'application/pdf', filename: r.filename ?? 'סיכום.pdf', inline: true };
    },
    'POST /api/portal/notifications/template': async ({ me }) => {
      need(me, 'settings.manage');
      return notify.submitTemplate(me);
    },
    /** הרצה עכשיו של עבודת הרקע (בדיקה): מנויים שהגיע זמנם, והמייל לצוות על עריכות שממתינות */
    'POST /api/portal/notifications/run': async ({ me }) => {
      need(me, 'settings.manage');
      await notify.syncDefaults();
      const a = await notify.tick();
      await profile.announce();
      await audit(db, { userId: me.id, action: 'portal.run', entity: 'settings', entityId: 'portal', after: { sent: a.sent ?? 0 } });
      return { ok: true, sent: a.sent ?? 0 };
    },

    // ===== תלמיד אחד: המצב שלו באזור האישי (לכרטיס התלמיד) =====
    'GET /api/portal/student': async ({ me, url }) => {
      const s = await studentFor(me, url.searchParams.get('id'));
      const accounts = await accountsList(s);
      const last = new Map((await db.query("SELECT viewer, max(at) AS at, count(*)::int AS n FROM portal_activity WHERE student_id = $1 AND action IN ('login', 'card') GROUP BY viewer", [s.id])).rows.map(r => [r.viewer, r]));
      const blocks = (await db.query('SELECT viewer, mode FROM portal_blocks WHERE student_id = $1 AND mode = ANY($2::text[])', [s.id, BLOCK_MODE_KEYS])).rows;
      const subs = new Map((await db.query('SELECT viewer, frequency, send_time, channels, source, next_at FROM portal_subscriptions WHERE student_id = $1', [s.id])).rows.map(r => [r.viewer, r]));
      const settings = await portalSettings(db);
      const linked = async a => (await familyStudents(db, { kind: a.kind, value: a.viewer, ...(a.e164 ? { e164: a.e164, local: false } : {}) })).some(x => x.id === s.id);
      const out = [];
      for (const acc of accounts) {
        const { keys = [acc.viewer], e164 = null, ...a } = acc;   // keys and e164 stay here (not in the answer)
        const sub = subs.get(a.viewer);
        out.push({ ...a, text: a.text ?? a.viewer, active: await linked({ ...a, e164 }), lastSeen: last.get(a.viewer)?.at ?? null, visits: last.get(a.viewer)?.n ?? 0,
          blocked: Object.keys(BLOCK_MODES).filter(m => blocks.some(b => b.mode === m && (b.viewer === '' || b.viewer === a.viewer || keys.includes(b.viewer)))),
          pilot: [a.viewer, ...keys].some(k => settings.pilot.includes(k)),
          notifications: sub && sub.frequency !== 'off' ? { frequency: sub.frequency, frequencyText: FREQUENCIES[sub.frequency], time: sub.send_time, channels: sub.channels, source: sub.source } : null });
      }
      const group = s.group_id ? (await db.query('SELECT name FROM registration_groups WHERE id = $1', [s.group_id])).rows[0] : null;
      const parentsOff = s.group_id != null && settings.login.parentsOffGroups.includes(s.group_id)
        ? { group: group?.name ?? s.group_id, allowed: settings.login.parentsAllowedStudents.includes(s.id) } : null;
      return { studentId: s.id, open: settings.open, openText: OPEN_STATES[settings.open], accounts: out, parentsOff, fileBlocked: Object.keys(BLOCK_MODES).filter(m => blocks.some(b => b.mode === m && b.viewer === '')),
        pendingEdits: (await profile.list({ status: 'pending', studentId: s.id })).length, modes: BLOCK_MODES, canManage: can(me, 'settings.manage'), staffLogin: settings.login.staff };
    },

    /**
     * תלמיד בקבוצה שסגורה להורים (למשל "בוגרי קבוצה"): לאפשר להורים שלו בכל זאת להיכנס, כשיש סיבה, או לבטל את זה.
     * body: { studentId, allowed }. נשמר ברשימה login.parentsAllowedStudents, כך שהשינוי נרשם ביומן כמו כל הגדרה.
     */
    'POST /api/portal/parents-allowed': async ({ me, body }) => {
      need(me, 'settings.manage');
      const s = await studentFor(me, body.studentId);
      const now = (await portalSettings(db)).login.parentsAllowedStudents;
      const next = body.allowed === true ? [...new Set([...now, s.id])] : now.filter(x => x !== s.id);
      await savePortalSettings(db, me, { login: { parentsAllowedStudents: next } });
      return { ok: true, allowed: next.includes(s.id) };
    },
    /** "תצוגה כהורה": קישור חד פעמי (דקה אחת) שמכניס את איש הצוות לאזור האישי, ישר לתיק של התלמיד */
    'POST /api/portal/preview-link': async ({ me, body }) => {
      need(me, 'students.view_full');
      const settings = await portalSettings(db);
      if (!settings.login.staff) throw fail(403, 'כניסת הצוות לאזור האישי כבויה בהגדרות');
      if (!me.email) throw fail(400, 'כדי להיכנס לאזור האישי צריך כתובת מייל בחשבון שלך');
      const s = body.studentId ? await studentFor(me, body.studentId) : null;
      const token = newId(32);
      await db.query("DELETE FROM portal_preview_tokens WHERE expires_at < now() - interval '1 day'");
      await db.query('INSERT INTO portal_preview_tokens (token_hash, user_id, student_id, expires_at) VALUES ($1,$2,$3,$4)', [sha256(token), me.id, s?.id ?? null, new Date(now().getTime() + 60_000)]);
      await audit(db, { userId: me.id, action: 'portal.preview', entity: 'student', entityId: s?.id ?? null });
      return { url: `${settings.url}/preview#${token}` };
    },
  };

  /** רשימת התלמידים לבחירת קהל של הודעה (שם וקבוצה), מתוך ההיקף של המשתמש */
  routes['GET /api/portal/students'] = async ({ me }) => {
    need(me, 'messages.send');
    const rows = await cacheFor(db).students(me);
    const names = displayNames(rows);
    const seen = new Set();
    return { students: rows.filter(s => !seen.has(s.id) && seen.add(s.id) && ['active', 'trial', 'suspended'].includes(s.status ?? 'active')).map(s => ({ id: s.id, name: names.get(s.id), group: s.group_name ?? null })) };
  };

  let timer = null;
  return {
    parts: { profile, messages, notify }, routes,
    /** עבודות הרקע של האזור האישי (רק בשרת האמיתי): התראות להורים, והמייל לצוות על עריכות שממתינות (למשל אחרי שבת) */
    start() {
      notify.start();
      // round 22: the notice ran inside the requests' job before; now on its own, once a minute (it rests on Shabbat by itself)
      if (!timer) { timer = setInterval(() => profile.announce(), 60_000); timer.unref?.(); }
    },
    loadPrincipal: id => loadPrincipal(db, id),
  };
}
