// סבב 12, האזור האישי להורים: הכלים של חיבור ה־MCP (src/mcp.mjs) ושל העוזר הפנימי (src/ai.mjs).
// הכל עובר דרך אותם נתיבים ואותן בדיקות הרשאה כמו המסך "האזור האישי" (src/portal-admin.mjs).
// בעוזר הפנימי פעולת כתיבה היא הצעה שהמשתמש מאשר בכרטיס.
import { can } from './permissions.mjs';
import { MESSAGE_PLACEHOLDERS, TITLE_MAX, BODY_MAX } from './portal-messages.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const PLACEHOLDER_LIST = Object.keys(MESSAGE_PLACEHOLDERS).join(', ');
/** The filters of the tab "עריכות פרטים" (no status = all). No "waiting" filter (the user, 2026-11-23), as on the screen. */
const EDIT_FILTERS = ['applied', 'rejected', 'reverted'];
/** task 4.7: who made the edit, by the student's card (the filter "מי ערך" of the tab) */
const WHO_FILTERS = ['student', 'father', 'mother', 'parent', 'staff', 'unknown'];
const WHO_HELP = 'who: רק עריכות של student (התלמיד) / father (האב) / mother (האם) / parent (הורה, מהטלפון הנוסף של ההורים) / staff (איש צוות) / unknown (לא ידוע), לפי הכתובת או הטלפון שבכרטיס.';
const EDIT_FIELDS_HELP = 'לכל עריכה: roles ו־whoText (מי ערך, לפי הכרטיס), viewer (הכתובת או הטלפון שאיתם נכנס, רק למי שרואה פרטי קשר), createdAt; בעריכה מהאזור האישי הישן גם legacy: actor (מי ערך שם, רק למי שרואה פרטי קשר), at ו־atText (מתי, תאריך עברי ושעון ניו יורק), decision ו־decisionText (ההחלטה האחרונה שם: keep = הצוות השאיר אותה שם, approve = נכתבה בדעתא, pending); ובפרט sameAsStudent כשהעריכה שמה אצל הורה מייל או טלפון זהים לשל התלמיד (או להפך).';
const LEGACY_HELP = 'קריאה בלבד, כמו החלון "ייבוא מהאזור האישי הישן" (בלשונית החסימות): החסימות שעוד לא קיימות כאן ומה מהן לא ייובא; עריכות פרטים שנשמרו רק שם ואינן בכרטיס (edits), ולכל אחת מי ערך (actorRole: student / father / mother / parent / staff / unknown, לפי הכרטיס כמו שהוא היום; actorRoleText; actor: הכתובת או הטלפון, רק למי שרואה פרטי קשר), מתי (at, ו־atText בתאריך עברי ושעון ניו יורק), ההחלטה האחרונה שם (decision: keep = הצוות השאיר אותה שם ולא כתב בדעתא, approve = נכתבה בדעתא, pending, או null: אף אחד לא החליט; decisionText, decidedAt), reviewed, ו־sameAsStudent כשהערך זהה למייל או לטלפון של התלמיד; editsImported (לכמה תלמידים כבר יובאו: הן בלשונית "עריכות פרטים"); תמונות שיש רק שם; ואנשי צוות בלי משתמש כאן. הייבוא עצמו רק במסך.';
const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const AUDIENCE = { type: 'object', description: 'למי: { kind: "all" } · { kind: "students", studentIds: [...] } · { kind: "filter", filter: עץ הסינון המתקדם (למשל מ־filter_from_text) } · { kind: "view", viewId: מזהה תצוגה שמורה } · { kind: "list", listId: מזהה רשימת מעקב (tracking_lists_list) }' };
const SETTINGS_HELP = 'open: maintenance (סגור: רק מי שב־closedAllow) | closed (צוות בלבד) | pilot (צוות ורשימת הפיילוט) | open (כולם). pilotAdd / pilotRemove: רשימת מיילים (או טלפונים) להוסיף לרשימת הפיילוט או להסיר ממנה; pilot: הרשימה כולה. closedAllow: מי בכל זאת נכנס כשהאזור האישי סגור (מיילים או טלפונים, הרשימה כולה). show: { attendance, grades, documents, details, photo, contacts, publishHour (0 עד 23) } (אין מתג "אישורים": אישור מוצג באזור האישי רק כ"אישור" בסדר שהוא מכסה, בלי פרטים ובלי הערה. אין מתג "איחורים": איחור מוצג להורים ולתלמיד תמיד כנוכחות ונספר כנוכחות, בלי דקות. show.approvals או show.late שנשלחים לא משנים דבר). login: { sms, parentsOffGroups, parentsAllowedStudents }. notifications: { enabled, defaultFrequency, defaultTime, defaultWeekday, email, whatsapp, ratePerMinute, copyToStudent, requireApproval, onlySignedIn, studentToParents }. contacts: [...]. קבועות (שמירה של ערך אחר נדחית): תלמיד מושהה וההורים שלו לא נכנסים לאזור האישי בכלל (המתג login.suspended הוסר, ושמירה של true נדחית; הם מקבלים בכניסה אותה תשובה כמו כתובת שאינה רשומה, בלי משפט הסבר; תצוגה כהורה של הצוות עובדת); מסבב 21: הערות חיצוניות מוצגות תמיד (להורים ולתלמיד); תלמיד רואה מבחנים ומסמכים כמו ההורים; כניסת צוות (גם בקוד), טלפונים ומיילים נוספים וטלפוני ההורים פותחים כניסה; בדיקת "אני לא רובוט" נדרשת תמיד; עריכת פרטים (edit, כולה קבועה מסבב 22, בלי מתג: אין הגדרה שמעכבת אותה; היא נסגרת רק כש־show.details, "פרטי התלמיד וההורים", כבוי, או בחסימה של עריכת פרטים לתיק או לחשבון) = הורים, תלמידים ואנשי צוות (איש צוות כמו הורה, עם הרשאת עריכת תלמידים) רק משלימים פרטים שחסרים, מיד, בלי שינוי של פרט קיים, בלי מחיקה ובלי המתנה לאישור, ותמונה רק כשאין לתלמיד תמונה (גם הורה לא מחליף תמונה); אין בקשות אישור מהאזור האישי; הסיכומים יוצאים מ־hanhala@school.example; גודל הדף בסיכום במייל לפי מקום המגורים של המשפחה.';
const MESSAGE_FIELDS = { id: { type: 'integer', description: 'הודעה קיימת (לעדכון)' }, title: s('כותרת'), body: s(`תוכן ההודעה. אפשר לשלב ${PLACEHOLDER_LIST}`), tone: s('סוג', { enum: ['info', 'praise', 'warn'] }),
  audience: { ...AUDIENCE, description: `${AUDIENCE.description}. חובה בהודעה חדשה; קהל שאינו מוכר נדחה (לא "כולם").` }, who: { type: 'array', items: { type: 'string', enum: ['parent', 'student'] }, description: 'מי רואה: ההורים, התלמיד, או שניהם' },
  startsAt: s('מתי להתחיל להציג (ISO 8601). ריק = מעכשיו'), endsAt: s('עד מתי (ISO 8601). ריק = בלי מועד סיום'), active: { type: 'boolean', description: 'false = מושהית' } };

/** כלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs (perm, write, destructive, idempotent) */
export function portalMcpTools() {
  return [
    { name: 'portal_overview', title: 'האזור האישי: מצב והגדרות', description: 'המצב של האזור האישי של ההורים: פתוח / פיילוט / סגור, כל ההגדרות (מה מוצג, עריכה, התראות, אנשי קשר), וכמה עריכות ממתינות, כניסות, הודעות ומנויים יש עכשיו.',
      perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/portal/overview') },
    { name: 'portal_settings_save', title: 'האזור האישי: שינוי הגדרות', description: `שינוי הגדרות של האזור האישי (שולחים רק מה שמשתנה). ${SETTINGS_HELP} פתיחה וסגירה (open) ומי נכנס כשסגור (closedAllow) לא משתנים בכלי הזה, רק במסך.`,
      perm: 'settings.manage', write: true, idempotent: true, input: obj({ settings: { type: 'object', description: 'רק השדות שמשתנים' } }, ['settings']),
      run: async (a, api) => {
        // פתיחה וסגירה של האזור האישי, והכניסה של הצוות בקוד במייל, משפיעות על כולם: רק במסך "האזור האישי", או בעוזר הפנימי באישור בכרטיס
        if (a.settings && typeof a.settings === 'object' && (a.settings.open !== undefined || a.settings.closedAllow !== undefined)) throw fail(403, 'פתיחה וסגירה של האזור האישי, ומי נכנס כשהוא סגור, משתנים רק במסך "האזור האישי" במערכת הרישום (או בעוזר הפנימי, באישור בכרטיס). את שאר ההגדרות אפשר לשנות כאן.');
        return api.call('POST /api/portal/settings', { body: { settings: a.settings } });
      } },
    { name: 'portal_student', title: 'האזור האישי: תלמיד אחד', description: 'המצב של תלמיד באזור האישי: אילו חשבונות נכנסים לתיק שלו (אב, אם, התלמיד), מתי נכנסו לאחרונה, מה חסום, אילו התראות הוגדרו וכמה עריכות ממתינות.',
      perm: 'students.view_full', input: obj({ studentId: s('מזהה התלמיד') }, ['studentId']), run: (a, api) => api.call('GET /api/portal/student', { query: { id: a.studentId } }) },
    { name: 'portal_messages_list', title: 'האזור האישי: הודעות להורים', description: 'ההודעות שנכתבו להורים ולתלמידים באזור האישי: למי, מצב (מוצגת / מתוזמנת / הסתיימה / מושהית), וכמה ראו וסגרו ("הבנתי"). כל הודעה מוצגת עד שלוחצים "הבנתי".', perm: 'messages.send', input: obj({}),
      run: async (_a, api) => ({ messages: (await api.call('GET /api/portal/messages')).messages }) },
    { name: 'portal_message_preview', title: 'האזור האישי: כמה תלמידים בקהל', description: 'כמה תלמידים (ומי) נכללים בקהל של הודעה, לפני שכותבים אותה.', perm: 'messages.send', input: obj({ audience: AUDIENCE }, ['audience']),
      run: (a, api) => api.call('POST /api/portal/messages/preview', { body: { audience: a.audience } }) },
    { name: 'portal_message_save', title: 'האזור האישי: הודעה להורים', description: 'הודעה חדשה להורים ולתלמידים באזור האישי, או עדכון של הודעה קיימת (id). ההודעה מוצגת בראש התיק למי שנבחר, עד שלוחצים "הבנתי" (אין בחירה של תדירות; frequency שנשלח בכל זאת נזנח). בהודעה חדשה audience חובה. מי שאינו מנהל כותב רק לתלמידים שבהיקף שלו. כותרת עד 120 תווים ותוכן עד 2,000 (ארוך יותר נדחה, לא נחתך). התשובה: audienceText (למי נשמרה), students (לכמה תלמידים), dropped (תלמידים שכבר אינם קיימים והוסרו מהרשימה), missing (לכמה תלמידים חסר ערך למה ששולב).',
      perm: 'messages.send', write: true, openWorld: true, input: obj(MESSAGE_FIELDS),
      run: async (a, api) => { if (a.id == null && !a.audience) throw fail(400, 'בהודעה חדשה צריך לבחור למי היא (audience). ההודעה לא נשמרה.'); return api.call('POST /api/portal/messages/save', { body: a }); } },
    { name: 'portal_message_delete', title: 'האזור האישי: מחיקת הודעה', description: 'מחיקה של הודעה להורים (לא תוצג יותר).', perm: 'messages.send', write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/portal/messages/delete', { body: { id: a.id } }) },
    { name: 'portal_legacy_notices', title: 'האזור האישי: ההודעות האוטומטיות של האזור האישי הישן', description: 'יוצר כהודעות מושהות את שלוש ההודעות האוטומטיות של האזור האישי הישן, בנוסח שלהן: מילה טובה למי שנוכח ביותר מ־85% מתחילת השנה, תזכורת למי שאין לו טלפון אמריקאי, והתראה על נוכחות מתחת ל־15% (רק בקבוצות הנוכחיות). אף אחת לא מוצגת עד שמפעילים אותה במסך; את ההתראה מפעילים רק בנוסח שההנהלה אישרה. הודעה שכבר קיימת לא נוצרת שוב.',
      perm: 'settings.manage', write: true, idempotent: true, input: obj({}), run: (_a, api) => api.call('POST /api/portal/messages/legacy-notices', { body: {} }) },
    { name: 'portal_message_receipts', title: 'האזור האישי: מי ראה הודעה', description: 'אישור קריאה: מי ראה את ההודעה (כתובת ותלמיד), מתי לראשונה, כמה פעמים, ואם סגר אותה.', perm: 'messages.send',
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('GET /api/portal/messages/receipts', { query: { id: a.id } }) },
    { name: 'portal_edits_list', title: 'האזור האישי: עריכות פרטים', description: `עריכות פרטים שנעשו באזור האישי, עם הערך הקודם והחדש, כמו בלשונית "עריכות פרטים". בלי status (ברירת המחדל): הכל, החדשות ראשונות. status: applied (הוחלו, אפשר לשחזר) / rejected (נדחו) / reverted (שוחזרו). אין סינון של ממתינות: מה שהורים ותלמידים משלימים נשמר מיד, ועריכה ישנה שעוד ממתינה (או מהאזור האישי הישן) מופיעה ב"הכל" עם status: pending והסיבה, ועליה מחליטים ב־portal_edit_decide. ${WHO_HELP} ${EDIT_FIELDS_HELP}`,
      perm: 'students.edit', input: obj({ status: s('מצב (בלי: הכל)', { enum: EDIT_FILTERS }), who: s('מי ערך (בלי: כולם)', { enum: WHO_FILTERS }), studentId: s('רק של תלמיד אחד') }),
      run: (a, api) => api.call('GET /api/portal/edits', { query: { status: EDIT_FILTERS.includes(a.status) ? a.status : undefined, who: WHO_FILTERS.includes(a.who) ? a.who : undefined, student: a.studentId } }) },
    { name: 'portal_legacy_report', title: 'האזור האישי: מה עוד לא עבר מהאזור האישי הישן', description: LEGACY_HELP,
      perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/portal/legacy') },
    { name: 'portal_edit_decide', title: 'האזור האישי: החלטה על עריכה', description: 'approve: אישור של עריכה שממתינה (נכתבת לכרטיס בשמך). אם פרט בכרטיס שונה מאז שההורה ביקש, התשובה היא conflict: true עם conflicts (מה כתוב בכרטיס עכשיו ומה ההורה ביקש), ושום דבר לא נשמר: לשאול את המשתמש, ורק אז לשלוח שוב עם force: true. reject: דחייה. revert: שחזור של עריכה שהוחלה (כל פרט חוזר לערך הקודם, אם לא שונה שוב מאז).',
      perm: 'students.edit', write: true, input: obj({ id: { type: 'integer' }, decision: s('ההחלטה', { enum: ['approve', 'reject', 'revert'] }), note: s('הערה (לדחייה)'), force: { type: 'boolean', description: 'אישור גם כשהפרט שונה בכרטיס מאז (רק אחרי שהמשתמש ראה את שני הערכים)' } }, ['id', 'decision']),
      run: (a, api) => api.call('POST /api/portal/edits/decide', { body: a }) },
    { name: 'portal_blocks_list', title: 'האזור האישי: חסימות', description: 'החסימות באזור האישי: כניסה או עריכת פרטים, לתיק שלם או לחשבון אחד.', perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/portal/blocks') },
    { name: 'portal_block_set', title: 'האזור האישי: חסימה או שחרור', description: 'חסימה (או שחרור: blocked false) של כניסה (access) או עריכת פרטים (edit). viewer ריק = כל החשבונות של התיק; אחרת מייל או טלפון של חשבון אחד. חל מיד, גם על מי שמחובר.',
      perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ studentId: s('מזהה התלמיד'), mode: s('מה לחסום', { enum: ['access', 'edit'] }), viewer: s('חשבון אחד (מייל או טלפון). ריק = כל התיק'), blocked: { type: 'boolean', description: 'false = שחרור' }, note: s('הערה לצוות') }, ['studentId', 'mode']),
      run: (a, api) => api.call('POST /api/portal/blocks', { body: a }) },
    { name: 'portal_activity', title: 'האזור האישי: יומן הפעילות', description: 'יומן הפעילות של האזור האישי: כניסות, פתיחת תיקים, מסמכים, עריכות, וכניסות שנדחו (request: בקשות לאישור מלפני שבוטלו בסבב 22). אפשר לסנן לפי תלמיד, לפי מייל או טלפון, ולפי פעולה. 100 בכל קריאה; before = המזהה האחרון מהקריאה הקודמת.',
      perm: 'audit.view', input: obj({ studentId: s('מזהה תלמיד'), viewer: s('מייל או טלפון'), action: s('פעולה', { enum: ['login', 'logout', 'card', 'document', 'report', 'edit', 'request', 'subscription', 'denied', 'code-sms'] }), before: { type: 'integer' } }),
      run: (a, api) => api.call('GET /api/portal/activity', { query: { student: a.studentId, viewer: a.viewer, action: a.action, before: a.before } }) },
    { name: 'portal_notifications', title: 'האזור האישי: התראות להורים', description: 'סיכומי הנוכחות שנשלחים להורים: כמה מנויים בכל תדירות, מצב החיבור והתבנית של וואטסאפ, ו־200 השליחות האחרונות (נשלח, נכשל, דולג, ולמה).',
      perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/portal/notifications') },
    { name: 'portal_preview_link', title: 'האזור האישי: תצוגה כהורה', description: 'קישור חד פעמי (תקף לדקה אחת) שמכניס אותך לאזור האישי כאיש צוות, ישר לתיק של התלמיד, כפי שההורים רואים אותו. למסור למשתמש כקישור ללחיצה.',
      perm: 'students.view_full', write: true, input: obj({ studentId: s('מזהה התלמיד') }), run: (a, api) => api.call('POST /api/portal/preview-link', { body: { studentId: a.studentId } }) },
  ];
}

/** כלים לעוזר הפנימי (toolset ב־src/ai.mjs) */
export function portalAiTools({ me, propose, routes }) {
  if (!routes) return [];
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body });
  };
  const tools = [];
  if (can(me, 'students.view_full')) tools.push({
    name: 'portal_student', label: () => 'בודק את האזור האישי של התלמיד',
    description: 'המצב של תלמיד באזור האישי של ההורים: אילו חשבונות נכנסים לתיק (אב, אם, התלמיד), מתי נכנסו לאחרונה, מה חסום, אילו התראות הוגדרו ועריכות שממתינות.',
    input_schema: { type: 'object', properties: { student_id: { type: 'string' } }, required: ['student_id'] },
    run: input => call('GET /api/portal/student', { query: { id: input.student_id } }),
  });
  if (can(me, 'settings.manage')) tools.push({
    name: 'portal_overview', label: () => 'בודק את מצב האזור האישי',
    description: 'האזור האישי של ההורים: פתוח / פיילוט / סגור, ההגדרות, וכמה עריכות ממתינות, כניסות, הודעות ומנויים יש. עם include: "notifications" גם יומן השליחות של סיכומי הנוכחות; "blocks": החסימות.',
    input_schema: { type: 'object', properties: { include: { type: 'string', enum: ['notifications', 'blocks'] } } },
    run: async input => { const o = await call('GET /api/portal/overview'); const extra = input.include === 'notifications' ? await call('GET /api/portal/notifications') : input.include === 'blocks' ? await call('GET /api/portal/blocks') : null;
      return { settings: { ...o.settings, pilot: `${o.settings.pilot.length} כתובות` }, counts: o.counts, ...(extra ? { [input.include]: extra } : {}) }; },
  });
  if (can(me, 'students.edit')) tools.push({
    name: 'portal_edits', label: () => 'בודק עריכות פרטים מהאזור האישי',
    description: `עריכות פרטים שהורים ותלמידים עשו באזור האישי, עם הערך הקודם והחדש, כמו בלשונית "עריכות פרטים". בלי status (ברירת המחדל): הכל, החדשות ראשונות. status: applied (הוחלו, אפשר לשחזר), rejected (נדחו), reverted (שוחזרו). אין סינון של ממתינות: מה שהורים ותלמידים משלימים נשמר מיד, ועריכה ישנה שעוד ממתינה (או מהאזור האישי הישן) מופיעה ב"הכל" עם status: pending והסיבה. ${WHO_HELP} ${EDIT_FIELDS_HELP}`,
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: EDIT_FILTERS }, who: { type: 'string', enum: WHO_FILTERS }, student_id: { type: 'string' } } },
    run: async input => ({ edits: (await call('GET /api/portal/edits', { query: { status: EDIT_FILTERS.includes(input.status) ? input.status : undefined, who: WHO_FILTERS.includes(input.who) ? input.who : undefined, student: input.student_id } })).edits.slice(0, 60) }),
  });
  if (can(me, 'settings.manage')) tools.push({
    name: 'portal_legacy', label: () => 'בודק מה עוד לא עבר מהאזור האישי הישן',
    description: LEGACY_HELP,
    input_schema: { type: 'object', properties: {} },
    run: async () => { const r = await call('GET /api/portal/legacy'); return { ...r, edits: r.edits.slice(0, 80), blocks: r.blocks.slice(0, 60), skipped: r.skipped.slice(0, 40), ...(r.edits.length > 80 ? { editsTotal: r.edits.length } : {}) }; },
  });
  if (can(me, 'messages.send')) tools.push({
    name: 'portal_messages', label: () => 'בודק את ההודעות להורים באזור האישי',
    description: 'ההודעות שנכתבו להורים ולתלמידים באזור האישי: למי, מצב, וכמה ראו וסגרו. כל הודעה מוצגת עד שלוחצים "הבנתי". עם message_id: מי בדיוק ראה (אישור קריאה).',
    input_schema: { type: 'object', properties: { message_id: { type: 'integer' } } },
    run: async input => (input.message_id ? call('GET /api/portal/messages/receipts', { query: { id: input.message_id } }) : { messages: (await call('GET /api/portal/messages')).messages }),
  });
  if (!propose) return tools;
  if (can(me, 'messages.send')) tools.push({
    name: 'propose_portal_message', label: () => 'מכין הודעה להורים באזור האישי לאישורך',
    description: `הצעת הודעה להורים ולתלמידים באזור האישי (חדשה, או עדכון לפי id). audience: { kind: all } | { kind: students, studentIds } | { kind: filter, filter } | { kind: view, viewId } | { kind: list, listId } (רשימת מעקב). who: parent / student. ההודעה מוצגת עד שלוחצים "הבנתי" (אין בחירה של תדירות). בתוכן אפשר ${PLACEHOLDER_LIST}. כותרת עד 120 תווים ותוכן עד 2,000. לא נשמר דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: { id: { type: 'integer' }, title: { type: 'string' }, body: { type: 'string' }, tone: { type: 'string', enum: ['info', 'praise', 'warn'] }, audience: { type: 'object' },
      who: { type: 'array', items: { type: 'string', enum: ['parent', 'student'] } }, ends_at: { type: 'string' } }, required: ['title', 'body', 'audience'] },
    run: async input => {
      const title = String(input.title ?? '').trim(), text = String(input.body ?? '').trim();
      if (title.length > TITLE_MAX || text.length > BODY_MAX) throw fail(400, `ההודעה ארוכה מדי: כותרת עד ${TITLE_MAX} תווים ותוכן עד ${BODY_MAX}. קצרו אותה ונסו שוב.`);
      const preview = await call('POST /api/portal/messages/preview', { body: { audience: input.audience, text: `${title}\n${text}`, id: input.id ?? null } });
      const who = Array.isArray(input.who) && input.who.length ? input.who : ['parent', 'student'];
      // task 4.4: no frequency (every message waits for "הבנתי"); one that is sent anyway is not passed on
      return propose('portal_message', { route: 'POST /api/portal/messages/save', body: { id: input.id, title, body: text, tone: input.tone ?? 'info', audience: preview.audience, who, endsAt: input.ends_at || null } },
        { title: input.id ? 'עדכון הודעה באזור האישי' : 'הודעה להורים באזור האישי', icon: 'message', to: `${preview.text} (${preview.count} תלמידים)`, text: `${title}\n${text}`,
          fields: [...(preview.missing ?? []).map(m => ['חסר ערך', `ל־${m.count} תלמידים חסר ${m.label}`]), ['רואים', who.map(w => ({ parent: 'ההורים', student: 'התלמיד' }[w])).join(' ו')], ['מוצגת', 'עד שלוחצים "הבנתי"']], confirm: 'שמירה' });
    },
  });
  if (can(me, 'students.edit')) tools.push({
    name: 'propose_portal_edit_decision', label: () => 'מכין החלטה על עריכה מהאזור האישי לאישורך',
    description: 'הצעת החלטה על עריכת פרטים מהאזור האישי (edit_id מ־portal_edits): approve = אישור של עריכה שממתינה, reject = דחייה, revert = שחזור של עריכה שהוחלה. לא נעשה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { edit_id: { type: 'integer' }, decision: { type: 'string', enum: ['approve', 'reject', 'revert'] }, note: { type: 'string' } }, required: ['edit_id', 'decision'] },
    run: async input => {
      const e = (await call('GET /api/portal/edits', { query: { status: input.decision === 'revert' ? 'applied' : 'pending' } })).edits.find(x => x.id === Number(input.edit_id));
      if (!e) throw new Error('העריכה לא נמצאה');
      const word = { approve: 'אישור עריכה מהאזור האישי', reject: 'דחיית עריכה מהאזור האישי', revert: 'שחזור עריכה מהאזור האישי' }[input.decision];
      // פרט ששונה בכרטיס מאז שההורה ביקש: הכרטיס מראה מה כתוב שם עכשיו, ואישור הכרטיס הוא אישור בכל זאת
      const stale = input.decision === 'approve' && e.changes.some(c => c.stale);
      return propose('portal_edit', { route: 'POST /api/portal/edits/decide', body: { id: e.id, decision: input.decision, note: input.note ? String(input.note).slice(0, 300) : undefined, ...(stale ? { force: true } : {}) } },
        { title: word, icon: 'edit', to: e.studentName, fields: e.changes.slice(0, 8).map(c => [c.label, `${c.from ?? '(ריק)'} ← ${c.to ?? '(נמחק)'}${c.stale ? ` (בכרטיס עכשיו: ${c.current ?? 'ריק'})` : ''}`]),
          ...(stale ? { text: 'פרט בכרטיס שונה מאז שההורה ביקש. אישור כאן כותב את הערך של ההורה במקום מה שכתוב בכרטיס עכשיו.' } : {}), confirm: 'מאשר' });
    },
  });
  if (can(me, 'settings.manage')) tools.push({
    name: 'propose_portal_block', label: input => `מכין ${input.blocked === false ? 'שחרור חסימה' : 'חסימה'} באזור האישי לאישורך`,
    description: 'הצעת חסימה (או שחרור: blocked false) באזור האישי: access = כניסה, edit = עריכת פרטים. viewer ריק = כל התיק, אחרת מייל או טלפון של חשבון אחד. לא נעשה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { student_id: { type: 'string' }, mode: { type: 'string', enum: ['access', 'edit'] }, viewer: { type: 'string' }, blocked: { type: 'boolean' }, note: { type: 'string' } }, required: ['student_id', 'mode'] },
    run: async input => {
      const st = await call('GET /api/portal/student', { query: { id: input.student_id } });
      const name = (await call('GET /api/portal/students')).students.find(x => x.id === input.student_id)?.name ?? input.student_id;
      return propose('portal_block', { route: 'POST /api/portal/blocks', body: { studentId: input.student_id, mode: input.mode, viewer: input.viewer || undefined, blocked: input.blocked !== false, note: input.note ? String(input.note).slice(0, 200) : undefined } },
        { title: `${input.blocked === false ? 'שחרור חסימה' : 'חסימה'} באזור האישי: ${st.modes[input.mode]}`, icon: 'lock', to: name, fields: [['חשבון', input.viewer || 'כל התיק']], confirm: 'מאשר' });
    },
  }, {
    name: 'propose_portal_settings', label: () => 'מכין שינוי בהגדרות האזור האישי לאישורך',
    description: `הצעת שינוי בהגדרות של האזור האישי (רק מה שמשתנה). ${SETTINGS_HELP} לא נשמר דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: { settings: { type: 'object' }, summary: { type: 'string', description: 'מה משתנה, במשפט אחד בעברית' } }, required: ['settings', 'summary'] },
    run: async input => {
      const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
      // העוזר לא רואה את רשימת הפיילוט (רק כמה יש בה), ולכן לא שולח אותה כולה: רק מה להוסיף ומה להסיר
      if (settings.pilot !== undefined) throw fail(400, 'את רשימת הפיילוט משנים כאן רק עם pilotAdd (כתובות להוסיף) ו־pilotRemove (כתובות להסיר), בלי לשלוח את כל הרשימה.');
      const fields = Object.keys(settings).filter(k => k !== 'pilotAdd' && k !== 'pilotRemove').slice(0, 8).map(k => [k, JSON.stringify(settings[k]).slice(0, 120)]);
      if (settings.pilotAdd !== undefined || settings.pilotRemove !== undefined) {
        const now = new Set((await call('GET /api/portal/overview')).settings.pilot);
        const norm = v => String(v ?? '').trim().toLowerCase();
        const add = [...new Set((Array.isArray(settings.pilotAdd) ? settings.pilotAdd : []).map(norm).filter(Boolean))].filter(x => !now.has(x));
        const remove = [...new Set((Array.isArray(settings.pilotRemove) ? settings.pilotRemove : []).map(norm).filter(Boolean))].filter(x => now.has(x));
        fields.unshift(['רשימת הפיילוט', `מוסיף ${add.length}, מסיר ${remove.length}, נשארות ${now.size - remove.length + add.length} כתובות`], ...add.slice(0, 5).map(x => ['נוספת', x]), ...remove.slice(0, 5).map(x => ['מוסרת', x]));
      }
      return propose('portal_settings', { route: 'POST /api/portal/settings', body: { settings } },
        { title: 'שינוי בהגדרות האזור האישי', icon: 'settings', to: 'האזור האישי של ההורים', text: String(input.summary).slice(0, 400), fields, confirm: 'שמירה' });
    },
  });
  return tools;
}
