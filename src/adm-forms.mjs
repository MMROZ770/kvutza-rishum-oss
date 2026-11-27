// קבלת תלמידים: הטפסים ובונה השאלות (צד השרת), וקריאה / תיקון של טופס שמולא בידי הצוות.
//
// הכללים ששומרים על טופס שכבר פורסם (נבדקים כאן, לא רק במסך):
//   · עורכים תמיד טיוטה. הציבור רואה רק את מה שפורסם, ופרסום הוא פעולה נפרדת שיוצרת גרסה חדשה. כל גרסה נשמרת, וטופס שמולא מוצג בגרסה שבה מולא.
//   · מזהה של שאלה לא משתנה ולא ממוחזר: מזהה ששימש פעם שאלה אחרת (גם אם נמחקה) לא יכול לשמש שאלה חדשה.
//   · שאלה שכבר יש עליה תשובות אי אפשר למחוק, רק לכבות. שאלה שפורסמה אי אפשר להפוך לסוג אחר (חוץ מקצר ↔ ארוך, בחירה ↔ רשימה נפתחת).
//   · שני אנשים שעורכים יחד: מי ששומר על בסיס עותק ישן מקבל הודעה ולא דורס.
//
// הגדרות של טופס (adm_forms.settings):
//   verify: 'start' | 'submit' | 'none'   מתי חייבים לאמת טלפון או מייל בקוד (לפני המילוי, לפני השליחה, או בכלל לא)
//   channels: ['sms','whatsapp','email']   מה אפשר לאמת: sms או whatsapp = טלפון (אותו דבר; round 22: איך הקוד נשלח לטלפון קובע המתג
//                                          "קודי אימות גם בוואטסאפ", src/wa-codes.mjs), email = מייל
//   editAfter: 'missing' | 'all' | 'none'  מה ממלא הטופס רשאי לשנות אחרי השליחה
//   closedText                             מה מוצג באתר כשהטופס סגור למילוי
//   used: { items: [], subs: {} }          פנימי: כל המזהים שהיו אי פעם בטופס (של שאלות, ושל אפשרויות בכל שאלה), כדי שלא ימוחזרו
//
// חובה לשמור על החתימות ensureDefaults / get / bySlug / byKind: שאר החלקים קוראים להן דרך ctx.forms.
import { newId, sha256 } from './security.mjs';
import { fail, needAdm, admCan, admSettings, admAudit, logEvent, needApplicant, recompute, applyIdent } from './adm-core.mjs';
import { formById, formBySlug, formByKind, formOut, definitionFor, createSubmission, readAnswers, storeAnswers, describeSubmission,
  FILE_LIMITS, fileFromDataUrl, saveFile, readFile, fileResult } from './adm-submissions.mjs';
import { ensureDefaultForms, DEFAULT_FORMS } from './adm-default-forms.mjs';
import { cleanDefinition, inputItems, itemById, answerText, typeOf, isEmpty } from '../public/adm-form-core.mjs';
import { diffDefinitions, sameDefinition, stable, collectIds, typesCompatible, itemTitle } from '../public/adm-form-diff.mjs';

const VERIFY = ['start', 'submit', 'none'];
const CHANNELS = ['sms', 'whatsapp', 'email'];
const EDIT_AFTER = ['missing', 'all', 'none'];
const BUILTIN = new Set(DEFAULT_FORMS.map(f => f.id));
/** כתובות שהאתר הציבורי משתמש בהן לדפים שלו: טופס חדש לא יכול לקבל אחת מהן */
const RESERVED_SLUGS = new Set(['api', 'c', 'sheli', 'index', 'app', 'site', 'static', 'assets', 'preview', 'admin', 'login', 'mcp', 'sw', 'favicon', 'robots', 'form', 'forms', 'home']);
const PREVIEW_MS = 2 * 3_600_000;
const MAX_FILES_PER_SUBMISSION = 24;      // הצוות רשאי ליותר מהציבור (12), למשל כשמחליפים קבצים בטופס שהוקלד

const idOf = v => String(v ?? '').trim();
/** מזהה מפרמטר: חסר או לא תקין → 400 */
function needId(value, what = 'מזהה') {
  const id = idOf(value);
  if (!id) throw fail(400, `חסר ${what}`);
  if (!/^[\w.:-]{1,64}$/.test(id)) throw fail(400, `${what} לא תקין`);
  return id;
}

/** ההגדרות של טופס כפי שהן נשמרות: רק מפתחות מוכרים, ערכים תקינים. before: ההגדרות הקיימות (מה שלא נשלח נשאר). */
export function cleanFormSettings(input, before = {}) {
  const out = { ...before };
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (src.verify !== undefined) { if (!VERIFY.includes(src.verify)) throw fail(400, 'הגדרת האימות לא מוכרת'); out.verify = src.verify; }
  if (src.channels !== undefined) {
    if (!Array.isArray(src.channels)) throw fail(400, 'רשימת דרכי האימות לא תקינה');
    out.channels = CHANNELS.filter(c => src.channels.includes(c));
  }
  if (src.editAfter !== undefined) { if (!EDIT_AFTER.includes(src.editAfter)) throw fail(400, 'ההגדרה "שינוי אחרי שליחה" לא מוכרת'); out.editAfter = src.editAfter; }
  if (src.closedText !== undefined) out.closedText = String(src.closedText ?? '').replace(/\u0000/g, '').trim().slice(0, 600);
  out.verify ??= 'start';
  out.channels ??= [...CHANNELS];
  out.editAfter ??= 'missing';
  if (out.verify !== 'none' && !out.channels.length) throw fail(400, 'כשנדרש אימות, צריך לבחור לפחות דרך אחת לאמת (טלפון או מייל)');
  return out;
}

/** בדיקות לפני פרסום, מעבר לתקינות ההגדרה: שיהיה מה למלא, ושהמערכת תדע למי הטופס שייך */
function publishProblems(kind, def) {
  const on = inputItems(def);
  if (!on.length) return 'אין בטופס אף שאלה פעילה. הוסף שאלה אחת לפחות לפני הפרסום.';
  if (kind === 'applicant' || kind === 'recommendation') {
    const roles = new Set(on.map(i => i.role).filter(Boolean));
    const missing = [['firstName', 'שם פרטי של התלמיד'], ['lastName', 'שם משפחה של התלמיד']].filter(([r]) => !roles.has(r)).map(([, label]) => `"${label}"`);
    if (missing.length) return `כדי שהמערכת תדע על איזה תלמיד מדובר, צריכה להיות בטופס שאלה פעילה שמסומנת ${missing.join(' ושאלה שמסומנת ')} (בשדה "המערכת קוראת מהתשובה").`;
  }
  return null;
}

export function admForms(ctx) {
  const { db, cipher } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());
  let ensured = null;

  const formRow = async (q, id, { lock = false } = {}) => {
    const row = (await q.query(`SELECT f.*, f.updated_at::text AS rev FROM adm_forms f WHERE f.id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw fail(404, 'הטופס לא נמצא');
    return row;
  };
  const stateOf = row => (!row.version ? 'never' : sameDefinition(row.published, row.draft) ? 'published' : 'changed');
  const userNames = async ids => {
    const list = [...new Set(ids.filter(Boolean))];
    if (!list.length) return new Map();
    return new Map((await db.query('SELECT id, display_name FROM users WHERE id = ANY($1)', [list])).rows.map(r => [r.id, r.display_name]));
  };
  /** הטופס כפי שהוא נשלח לבונה השאלות */
  const formForStaff = (row, req) => {
    const { used, ...settings } = row.settings ?? {};
    return { ...formOut(row), settings: cleanFormSettings({}, settings), rev: row.rev, state: stateOf(row), builtin: BUILTIN.has(row.id), url: `${ctx.publicBase(req)}/${row.slug}` };
  };
  const versionRows = async (q, formId) => (await q.query('SELECT version, definition, published_by, published_at FROM adm_form_versions WHERE form_id = $1 ORDER BY version', [formId])).rows;
  /** כמה טפסים שמולאו (בכל מצב) מכילים תשובה לכל שאלה: { itemId: n } */
  async function answeredCounts(q, formId) {
    const out = {};
    for (const r of (await q.query(`SELECT k AS id, count(*)::int AS n FROM adm_submissions s CROSS JOIN LATERAL jsonb_object_keys(s.answers) AS k
      WHERE s.form_id = $1 GROUP BY k`, [formId])).rows) out[r.id] = r.n;
    for (const r of (await q.query('SELECT secret_answers FROM adm_submissions WHERE form_id = $1 AND secret_answers IS NOT NULL', [formId])).rows) {
      try { for (const k of Object.keys(JSON.parse(cipher.decrypt(r.secret_answers)))) out[k] = (out[k] ?? 0) + 1; } catch { /* מפתח אחר או נתון פגום */ }
    }
    return out;
  }
  /** הסוג שבו כל שאלה פורסמה אי פעם: { itemId: type } (הגרסה האחרונה שבה הופיעה) */
  const publishedTypes = versions => { const out = {}; for (const v of versions) for (const item of v.definition?.items ?? []) out[item.id] = item.type; return out; };
  const usedOf = (row, versions) => {
    let used = collectIds(row.draft, row.settings?.used);
    used = collectIds(row.published, used);
    for (const v of versions) used = collectIds(v.definition, used);
    return used;
  };

  /** הכללים ששומרים על טופס שכבר פורסם ועל תשובות שכבר התקבלו. זורק 400 עם הסבר. */
  function guardHistory(def, { prev, published, used, answered }) {
    const prevIds = new Set((prev?.items ?? []).map(i => i.id));
    const usedIds = new Set(used.items);
    for (const item of def.items) {
      const was = published[item.id];
      if (was && !typesCompatible(was, item.type)) {
        throw fail(400, `אי אפשר לשנות את הסוג של "${itemTitle(item)}": השאלה כבר פורסמה, והתשובות שהתקבלו נשמרו בסוג הקודם. אפשר לכבות אותה ולהוסיף שאלה חדשה מהסוג הרצוי.`);
      }
      if (!prevIds.has(item.id) && usedIds.has(item.id) && !was) {
        throw fail(400, `המזהה של "${itemTitle(item)}" כבר שימש בטופס הזה שאלה אחרת שנמחקה. טען את המסך מחדש ונסה שוב.`);
      }
    }
    const nowIds = new Set(def.items.map(i => i.id));
    for (const item of prev?.items ?? []) {
      if (nowIds.has(item.id) || !answered[item.id]) continue;
      throw fail(400, `על השאלה "${itemTitle(item)}" כבר התקבלו תשובות (${answered[item.id]}), ולכן אי אפשר למחוק אותה. אפשר לכבות אותה: היא לא תוצג בטופס, והתשובות שהתקבלו נשמרות.`);
    }
  }

  const subRow = async (q, id, { lock = false } = {}) => {
    const row = (await q.query(`SELECT * FROM adm_submissions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw fail(404, 'הטופס שמולא לא נמצא');
    return row;
  };
  const subBrief = row => ({ id: row.id, formId: row.form_id, formVersion: row.form_version, season: row.season, status: row.status, applicantId: row.applicant_id,
    linkState: row.link_state, source: row.source, hasSecrets: !!row.secret_answers, createdAt: row.created_at, updatedAt: row.updated_at, submittedAt: row.submitted_at });

  const api = {
    /** יוצר את שני טופסי ברירת המחדל (שאלון למועמד, המלצה) אם אינם קיימים. בטוח לקריאה חוזרת. */
    ensureDefaults() { return (ensured ??= ensureDefaultForms(db, { publish: false }).catch(error => { ensured = null; throw error; })); },
    get: id => formById(db, id),
    bySlug: slug => formBySlug(db, slug),
    byKind: kind => formByKind(db, kind),
    /**
     * קישור של "תצוגה מקדימה באתר": מחזיר את הטופס ואת הטיוטה שלו, או null כשהקישור לא קיים או שפג תוקפו (שעתיים).
     * לאתר הציבורי (חלק B): מציגים את definition במקום הגרסה המפורסמת, ולא שומרים שום דבר.
     * @returns {Promise<{ form: object, definition: object } | null>}
     */
    async previewForm(token) {
      if (typeof token !== 'string' || !/^[\w-]{16,80}$/.test(token)) return null;
      const link = (await db.query("SELECT form_id, expires_at FROM adm_links WHERE token_hash = $1 AND purpose = 'preview'", [sha256(token)])).rows[0];
      if (!link || new Date(link.expires_at).getTime() <= now().getTime()) return null;
      const form = await formById(db, link.form_id);
      return form ? { form, definition: form.draft } : null;
    },
    cleanFormSettings,
  };

  const routes = {
    // ===== רשימת הטפסים =====
    'GET /api/admissions/forms': async ({ me, req }) => {
      needAdm(me, 'manage');
      await api.ensureDefaults();
      const rows = (await db.query(`SELECT f.*, f.updated_at::text AS rev FROM adm_forms f
        ORDER BY CASE f.kind WHEN 'applicant' THEN 0 WHEN 'recommendation' THEN 1 ELSE 2 END, f.created_at, f.id`)).rows;
      const counts = {};
      for (const r of (await db.query('SELECT form_id, status, count(*)::int AS n FROM adm_submissions GROUP BY form_id, status')).rows) (counts[r.form_id] ??= {})[r.status] = r.n;
      const last = new Map((await db.query('SELECT DISTINCT ON (form_id) form_id, published_at, published_by FROM adm_form_versions ORDER BY form_id, version DESC')).rows.map(r => [r.form_id, r]));
      const names = await userNames([...rows.map(r => r.updated_by), ...[...last.values()].map(r => r.published_by)]);
      return { forms: rows.map(row => {
        const f = formForStaff(row, req);
        const c = counts[row.id] ?? {};
        const draftItems = inputItems(row.draft);
        return { id: f.id, kind: f.kind, slug: f.slug, title: f.title, version: f.version, isOpen: f.isOpen, state: f.state, builtin: f.builtin, url: f.url,
          closedText: f.settings.closedText ?? '', questions: draftItems.length, counts: { drafts: c.draft ?? 0, submitted: c.submitted ?? 0 },
          changes: f.state === 'changed' ? diffDefinitions(row.published, row.draft).total : 0,
          updatedAt: f.updatedAt, updatedBy: names.get(f.updatedBy) ?? null, publishedAt: last.get(row.id)?.published_at ?? null, publishedBy: names.get(last.get(row.id)?.published_by) ?? null };
      }) };
    },

    // ===== טופס אחד לעריכה =====
    'GET /api/admissions/form': async ({ me, url, req }) => {
      needAdm(me, 'manage');
      const id = needId(url.searchParams.get('id'), 'מזהה טופס');
      await api.ensureDefaults();
      const row = await formRow(db, id);
      const versions = await versionRows(db, id);
      const answered = await answeredCounts(db, id);
      const used = usedOf(row, versions);
      const names = await userNames(versions.map(v => v.published_by));
      const perVersion = new Map((await db.query('SELECT form_version, count(*)::int AS n FROM adm_submissions WHERE form_id = $1 GROUP BY form_version', [id])).rows.map(r => [r.form_version, r.n]));
      const total = (await db.query("SELECT count(*) FILTER (WHERE status = 'submitted')::int AS submitted, count(*) FILTER (WHERE status = 'draft')::int AS drafts FROM adm_submissions WHERE form_id = $1", [id])).rows[0];
      return {
        form: formForStaff(row, req),
        versions: versions.map(v => ({ version: v.version, publishedAt: v.published_at, by: names.get(v.published_by) ?? null, submissions: perVersion.get(v.version) ?? 0,
          questions: inputItems(v.definition).length })),
        usedIds: used.items, usedSubIds: used.subs,
        publishedTypes: publishedTypes(versions), answered,
        counts: { submitted: total.submitted, drafts: total.drafts },
        changes: diffDefinitions(row.published, row.draft),
      };
    },

    /** גרסה שפורסמה בעבר, לצפייה: ההגדרה כפי שהייתה, ומה השתנה בה לעומת הגרסה שלפניה */
    'GET /api/admissions/form/version': async ({ me, url }) => {
      needAdm(me, 'manage');
      const id = needId(url.searchParams.get('id'), 'מזהה טופס');
      const version = Number(url.searchParams.get('version'));
      if (!Number.isInteger(version) || version < 1 || version > 100000) throw fail(400, 'מספר גרסה לא תקין');
      await formRow(db, id);
      const rows = (await db.query('SELECT version, definition, published_by, published_at FROM adm_form_versions WHERE form_id = $1 AND version IN ($2, $3) ORDER BY version', [id, version, version - 1])).rows;
      const v = rows.find(r => r.version === version);
      if (!v) throw fail(404, 'הגרסה לא נמצאה');
      const names = await userNames([v.published_by]);
      return { version, publishedAt: v.published_at, by: names.get(v.published_by) ?? null, definition: v.definition,
        changes: diffDefinitions(rows.find(r => r.version === version - 1)?.definition ?? null, v.definition) };
    },

    'POST /api/admissions/form/save': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      await api.ensureDefaults();
      const def = cleanDefinition(body?.draft);
      const title = body?.title === undefined ? null : String(body.title ?? '').replace(/\s+/g, ' ').trim();
      if (title !== null && (title.length < 2 || title.length > 120)) throw fail(400, 'שם הטופס צריך להיות בין 2 ל־120 תווים');
      const saved = await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        if (body.rev && body.rev !== row.rev) {
          const who = row.updated_by && row.updated_by !== me.id ? (await q.query('SELECT display_name FROM users WHERE id = $1', [row.updated_by])).rows[0]?.display_name : null;
          throw fail(409, `הטופס נשמר בינתיים ${who ? `בידי ${who}` : 'מחלון אחר'}. כדי לא לדרוס את השינויים האלה, טען את המסך מחדש (השינויים שלך נשמרים במכשיר הזה ויוצעו לך שוב).`);
        }
        const versions = await versionRows(q, id);
        const used = usedOf(row, versions);
        guardHistory(def, { prev: row.draft, published: publishedTypes(versions), used, answered: await answeredCounts(q, id) });
        const settings = { ...cleanFormSettings(body?.settings, row.settings ?? {}), used: collectIds(def, used) };
        const next = (await q.query(`UPDATE adm_forms SET title = $2, draft = $3, settings = $4, updated_by = $5, updated_at = clock_timestamp() WHERE id = $1
          RETURNING *, updated_at::text AS rev`, [id, title ?? row.title, JSON.stringify(def), JSON.stringify(settings), me.id])).rows[0];
        await admAudit(q, me, 'form.save', id, { title: next.title, items: def.items.length, changes: diffDefinitions(row.draft, def).lines.slice(0, 40) });
        return next;
      });
      return { ok: true, form: formForStaff(saved, req), changes: diffDefinitions(saved.published, saved.draft) };
    },

    'POST /api/admissions/form/publish': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      const out = await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        if (body.rev && body.rev !== row.rev) throw fail(409, 'הטופס השתנה מאז שפתחת את חלון הפרסום. טען את המסך מחדש ובדוק שוב מה מתפרסם.');
        const def = cleanDefinition(row.draft);
        const problem = publishProblems(row.kind, def);
        if (problem) throw fail(400, problem);
        if (row.version && sameDefinition(row.published, def)) throw fail(409, 'אין שינויים לפרסם: הטיוטה זהה לגרסה שמפורסמת עכשיו.');
        const version = row.version + 1;
        const changes = diffDefinitions(row.published, def);
        const open = typeof body.open === 'boolean' ? body.open : row.is_open;
        await q.query('INSERT INTO adm_form_versions (form_id, version, definition, published_by, published_at) VALUES ($1,$2,$3,$4,$5)', [id, version, JSON.stringify(def), me.id, now()]);
        const next = (await q.query(`UPDATE adm_forms SET published = $2, draft = $2, version = $3, is_open = $4, updated_by = $5, updated_at = clock_timestamp() WHERE id = $1
          RETURNING *, updated_at::text AS rev`, [id, JSON.stringify(def), version, open, me.id])).rows[0];
        await admAudit(q, me, 'form.publish', id, { version, open, changes: changes.lines.slice(0, 60) }, { version: row.version });
        return { next, version, changes };
      });
      return { ok: true, form: formForStaff(out.next, req), version: out.version, changes: out.changes };
    },

    /** פתיחה או סגירה של הטופס למילוי באתר (בלי לגעת בשאלות) */
    'POST /api/admissions/form/open': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      if (typeof body.open !== 'boolean') throw fail(400, 'חסר: לפתוח או לסגור');
      const next = await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        if (body.open && !row.version) throw fail(409, 'הטופס עוד לא פורסם. קודם מפרסמים את השאלות, ואז אפשר לפתוח אותו למילוי.');
        const settings = body.closedText === undefined ? (row.settings ?? {}) : { ...(row.settings ?? {}), closedText: cleanFormSettings({ closedText: body.closedText }, row.settings ?? {}).closedText };
        const r = (await q.query('UPDATE adm_forms SET is_open = $2, settings = $3 WHERE id = $1 RETURNING *, updated_at::text AS rev', [id, body.open, JSON.stringify(settings)])).rows[0];
        await admAudit(q, me, body.open ? 'form.open' : 'form.close', id, { open: body.open, closedText: settings.closedText ?? '' }, { open: row.is_open });
        return r;
      });
      return { ok: true, form: formForStaff(next, req) };
    },

    /** ביטול כל השינויים שלא פורסמו: הטיוטה חוזרת להיות הגרסה המפורסמת */
    'POST /api/admissions/form/discard': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      const next = await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        if (!row.version) throw fail(409, 'הטופס עוד לא פורסם, ולכן אין גרסה לחזור אליה.');
        const r = (await q.query('UPDATE adm_forms SET draft = published, updated_by = $2, updated_at = clock_timestamp() WHERE id = $1 RETURNING *, updated_at::text AS rev', [id, me.id])).rows[0];
        await admAudit(q, me, 'form.discard', id, { version: row.version, dropped: diffDefinitions(row.published, row.draft).lines.slice(0, 40) });
        return r;
      });
      return { ok: true, form: formForStaff(next, req), changes: diffDefinitions(next.published, next.draft) };
    },

    /** גרסה ישנה חוזרת להיות הטיוטה (לא מתפרסמת לבד). שאלות שנוספו מאז ויש עליהן תשובות נשארות בטופס, כבויות. */
    'POST /api/admissions/form/restore': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      const version = Number(body?.version);
      if (!Number.isInteger(version) || version < 1) throw fail(400, 'מספר גרסה לא תקין');
      const next = await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        const old = (await q.query('SELECT definition FROM adm_form_versions WHERE form_id = $1 AND version = $2', [id, version])).rows[0]?.definition;
        if (!old) throw fail(404, 'הגרסה לא נמצאה');
        const answered = await answeredCounts(q, id);
        const have = new Set(old.items.map(i => i.id));
        const kept = (row.draft?.items ?? []).filter(i => !have.has(i.id) && answered[i.id]).map(i => {
          const { showIf, ...rest } = i;
          return { ...rest, off: true, ...(showIf && have.has(showIf.item) ? { showIf } : {}) };
        });
        const def = cleanDefinition({ ...old, items: [...old.items, ...kept] });
        const versions = await versionRows(q, id);
        const settings = { ...(row.settings ?? {}), used: collectIds(def, usedOf(row, versions)) };
        const r = (await q.query(`UPDATE adm_forms SET draft = $2, settings = $3, updated_by = $4, updated_at = clock_timestamp() WHERE id = $1 RETURNING *, updated_at::text AS rev`,
          [id, JSON.stringify(def), JSON.stringify(settings), me.id])).rows[0];
        await admAudit(q, me, 'form.restore', id, { version, kept: kept.map(i => i.id) });
        return r;
      });
      return { ok: true, form: formForStaff(next, req), changes: diffDefinitions(next.published, next.draft) };
    },

    'POST /api/admissions/form/create': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      await api.ensureDefaults();
      if ((body?.kind ?? 'other') !== 'other') throw fail(400, 'אפשר ליצור רק טופס נוסף. טופס המועמד וטופס ההמלצה כבר קיימים.');
      const title = String(body?.title ?? '').replace(/\s+/g, ' ').trim();
      if (title.length < 2 || title.length > 120) throw fail(400, 'צריך לתת לטופס שם (בין 2 ל־120 תווים)');
      const slug = String(body?.slug ?? '').trim().toLowerCase();
      if (!/^[a-z][a-z0-9-]{1,39}$/.test(slug)) throw fail(400, 'הכתובת של הטופס: אותיות קטנות באנגלית, ספרות ומקף בלבד, מתחילה באות (2 עד 40 תווים). למשל: mivchan');
      if (RESERVED_SLUGS.has(slug)) throw fail(400, 'הכתובת הזו שמורה לדף אחר באתר. בחר כתובת אחרת.');
      if ((await db.query('SELECT 1 FROM adm_forms WHERE slug = $1', [slug])).rows.length) throw fail(409, 'כבר יש טופס עם הכתובת הזו. בחר כתובת אחרת.');
      const def = cleanDefinition({
        intro: { title, text: '' }, done: { title: 'הטופס התקבל', text: 'תודה. הטופס הגיע להנהלה.' },
        items: [
          { id: 'q1', type: 'section', label: 'פרטים' },
          { id: 'q2', type: 'text', label: 'שם משפחה', required: true, role: 'lastName', half: true },
          { id: 'q3', type: 'text', label: 'שם פרטי', required: true, role: 'firstName', half: true },
        ],
      });
      const id = `form-${newId(6)}`;
      const settings = { ...cleanFormSettings({ verify: 'start', editAfter: 'missing' }), used: collectIds(def) };
      await db.tx(async q => {
        await q.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings, updated_by) VALUES ($1,'other',$2,$3,$4,NULL,0,false,$5,$6)`,
          [id, slug, title, JSON.stringify(def), JSON.stringify(settings), me.id]);
        await admAudit(q, me, 'form.create', id, { title, slug });
      });
      return { ok: true, form: formForStaff(await formRow(db, id), req) };
    },

    'POST /api/admissions/form/delete': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      await db.tx(async q => {
        const row = await formRow(q, id, { lock: true });
        if (BUILTIN.has(id)) throw fail(409, 'את טופס המועמד ואת טופס ההמלצה אי אפשר למחוק. אפשר לסגור אותם למילוי.');
        const n = (await q.query('SELECT count(*)::int AS n FROM adm_submissions WHERE form_id = $1', [id])).rows[0].n;
        if (n) throw fail(409, `אי אפשר למחוק טופס שכבר מילאו אותו (${n} טפסים, כולל טיוטות). אפשר לסגור אותו למילוי.`);
        await q.query('DELETE FROM adm_links WHERE form_id = $1', [id]);
        await q.query('DELETE FROM adm_forms WHERE id = $1', [id]);
        await admAudit(q, me, 'form.delete', id, null, { title: row.title, slug: row.slug, version: row.version });
      });
      return { ok: true };
    },

    /** קישור לתצוגה מקדימה של הטיוטה באתר הציבורי (שעתיים). הקישור מציג בלבד: אי אפשר לשלוח דרכו טופס. */
    'POST /api/admissions/form/preview': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const id = needId(body?.id, 'מזהה טופס');
      await formRow(db, id);
      const token = newId(24);
      const expiresAt = new Date(now().getTime() + PREVIEW_MS);
      await db.query("DELETE FROM adm_links WHERE purpose = 'preview' AND expires_at < $1", [new Date(now().getTime() - 86_400_000)]);
      await db.query("INSERT INTO adm_links (token_hash, purpose, form_id, created_by, expires_at) VALUES ($1, 'preview', $2, $3, $4)", [sha256(token), id, me.id, expiresAt]);
      return { url: `${ctx.publicBase(req)}/?preview=${token}`, expiresAt };
    },

    // ===== טופס שמולא =====
    /** טופס שמולא, לתצוגה: שאלה ותשובה לפי הגרסה שבה מולא. תשובות רגישות רק למי שמנהל את הקבלה. edit=1 (ניהול): גם ההגדרה והערכים, לתיקון. */
    'GET /api/admissions/submission': async ({ me, url }) => {
      needAdm(me, 'any');
      const id = needId(url.searchParams.get('id'), 'מזהה טופס שמולא');
      const row = await subRow(db, id);
      const manage = admCan(me, 'manage');
      const form = await formById(db, row.form_id);
      const def = await definitionFor(db, row.form_id, row.form_version);
      const answers = await describeSubmission(db, cipher, row, { secrets: manage });
      const sensitive = new Set((def?.items ?? []).filter(i => i.sensitive).map(i => i.id));
      const files = (await db.query('SELECT id, question_id, filename, mime, size FROM adm_files WHERE submission_id = $1 ORDER BY created_at, id', [id])).rows
        .filter(f => manage || !sensitive.has(f.question_id))
        .map(f => ({ id: f.id, itemId: f.question_id, filename: f.filename, mime: f.mime, size: f.size }));
      const out = { submission: subBrief(row), form: { id: row.form_id, title: form?.title ?? '', kind: form?.kind ?? 'other', version: row.form_version, currentVersion: form?.version ?? row.form_version },
        answers, files, contacts: row.contacts ?? [] };
      if (url.searchParams.get('edit') === '1') {
        needAdm(me, 'manage');
        out.definition = def;
        out.values = readAnswers(cipher, row);
      }
      if (manage && row.secret_answers) await admAudit(db, me, 'submission.view-sensitive', id, { applicantId: row.applicant_id }).catch(() => {});
      return out;
    },

    /** קובץ של מועמד או של טופס. מי שרשאי רק לדרג רואה תמונות וקבצים שצורפו לתשובות, לא מסמכים אחרים. */
    'GET /api/admissions/file': async ({ me, url }) => {
      needAdm(me, 'any');
      const id = needId(url.searchParams.get('id'), 'מזהה קובץ');
      const file = await readFile(db, id);
      if (!file) throw fail(404, 'הקובץ לא נמצא');
      if (!admCan(me, 'view') && !['answer', 'photo'].includes(file.kind)) throw fail(403, 'אין הרשאה');
      if (file.kind === 'answer' && file.questionId && file.submissionId && !admCan(me, 'manage')) {
        const sub = (await db.query('SELECT form_id, form_version FROM adm_submissions WHERE id = $1', [file.submissionId])).rows[0];
        const def = sub ? await definitionFor(db, sub.form_id, sub.form_version) : null;
        if (itemById(def, file.questionId)?.sensitive) throw fail(403, 'אין הרשאה');
      }
      if (['intro', 'condition'].includes(file.kind)) await admAudit(db, me, 'file.view', id, { kind: file.kind, applicantId: file.applicantId }).catch(() => {});
      const out = fileResult(file, { download: url.searchParams.get('download') === '1' });
      // תמונה של מועמד לא משתנה (תמונה חדשה = מזהה חדש), ולכן הדפדפן רשאי לשמור אותה: רשימה של מאות מועמדים נטענת פעם אחת
      if (file.kind === 'photo' && file.mime.startsWith('image/') && out.inline) out.cache = 'private, max-age=86400, immutable';
      return out;
    },

    /**
     * הצוות מקליד טופס שהגיע על נייר, או מתקן תשובות בטופס קיים. source: 'staff'.
     * בלי id: טופס חדש (formId, ואפשר applicantId כדי לצרף אותו לתיק קיים). עם id: answers הוא תיקון (רק מה שנשלח משתנה; null מוחק תשובה).
     * שאלות חובה שחסרות אינן עוצרות את הצוות (הן חוזרות ב־missing). ערך לא תקין (טלפון, מייל, תאריך) עוצר: { ok: false, errors } ושום דבר לא נשמר.
     */
    'POST /api/admissions/submission/save': async ({ me, body }) => {
      needAdm(me, 'manage');
      const raw = body?.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? { ...body.answers } : null;
      if (!raw) throw fail(400, 'לא נשלחו תשובות');
      const submit = body.submit === true;
      const settings = await admSettings(db);
      const existing = body.id ? await subRow(db, needId(body.id, 'מזהה טופס שמולא')) : null;
      if (existing?.status === 'withdrawn') throw fail(409, 'הטופס הזה בוטל, ואי אפשר לשנות אותו.');
      const form = await formById(db, existing ? existing.form_id : needId(body.formId, 'מזהה טופס'));
      if (!form) throw fail(404, 'הטופס לא נמצא');
      if (!existing && !form.version) throw fail(409, 'הטופס עוד לא פורסם. קודם מפרסמים אותו בבונה השאלות.');
      const applicantForNew = !existing && body.applicantId ? (await needApplicant(db, needId(body.applicantId, 'מזהה מועמד'))).id : null;
      const season = !existing && typeof body.season === 'string' && settings.seasons.some(s => s.id === body.season) ? body.season : settings.season;
      const def = await definitionFor(db, form.id, existing ? existing.form_version : form.version);
      if (!def) throw fail(409, 'הגרסה של הטופס הזה לא נמצאה.');
      // תשובות רגישות: כשהשמירה שלהן כבויה לא מוסיפים חדשות, אבל תיקון של שאלה אחרת לא מוחק תשובות רגישות שכבר נשמרו
      if (!settings.sensitiveAnswers) for (const item of def.items) if (item.sensitive) delete raw[item.id];
      const storeSettings = { ...settings, sensitiveAnswers: settings.sensitiveAnswers || !!existing?.secret_answers };

      let done;
      try {
        done = await db.tx(async q => {
          const row = existing ? await subRow(q, existing.id, { lock: true }) : await createSubmission(q, { form, season, source: 'staff', applicantId: applicantForNew, db: q });
          const before = existing ? readAnswers(cipher, row) : {};
          const out = await storeAnswers(q, cipher, row, def, raw, { partial: true, keepOthers: !!existing, settings: storeSettings });
          if (Object.keys(out.errors).length) throw Object.assign(new Error('invalid answers'), { invalidAnswers: out });
          const changes = [];
          for (const item of def.items) {
            if (!typeOf(item)?.input) continue;
            const a = before[item.id]; const b = out.answers[item.id];
            if (stable(a) === stable(b)) continue;
            const text = v => (isEmpty(item, v) ? '' : item.sensitive ? 'מוסתר' : answerText(item, v));
            changes.push({ itemId: item.id, label: itemTitle(item), from: text(a), to: typeOf(item).upload && !isEmpty(item, a) && !isEmpty(item, b) ? 'קובץ אחר' : text(b), ...(item.sensitive ? { sensitive: true } : {}) });
          }
          const justSubmitted = submit && row.status === 'draft';
          if (justSubmitted) await q.query("UPDATE adm_submissions SET status = 'submitted', submitted_at = $2 WHERE id = $1", [row.id, now()]);
          if (existing && row.applicant_id && changes.length) {
            await logEvent(q, row.applicant_id, 'answers.changed', { submissionId: row.id, formId: form.id, formTitle: form.title, formKind: form.kind, by: 'staff', changes }, { actor: 'staff', userId: me.id });
          }
          await admAudit(q, me, existing ? 'submission.edit' : 'submission.create', row.id, { formId: form.id, applicantId: row.applicant_id, submit: justSubmitted, changed: changes.map(c => c.itemId) });
          return { row, out, changes, justSubmitted };
        });
      } catch (error) {
        if (error.invalidAnswers) return { ok: false, errors: error.invalidAnswers.errors, missing: error.invalidAnswers.missing };
        throw error;
      }

      const { row, out, changes, justSubmitted } = done;
      let applicantId = row.applicant_id ?? null;
      let linkState = row.link_state;
      const status = justSubmitted ? 'submitted' : row.status;
      const extraMissing = form.kind === 'applicant' ? (out.missing.length ? ['answers'] : []) : null;
      if (justSubmitted) {
        const linked = await ctx.match.linkSubmission(row.id, { userId: me.id });
        applicantId = linked?.applicantId ?? applicantId;
        linkState = linked?.state ?? linkState;
        if (applicantId) {
          await logEvent(db, applicantId, 'submission.staff', { submissionId: row.id, formId: form.id, formTitle: form.title, formKind: form.kind }, { actor: 'staff', userId: me.id });
          if (extraMissing) await recompute(db, applicantId, { now, userId: me.id, extraMissing });
          await ctx.emit('submission.received', applicantId, { submissionId: row.id, formKind: form.kind });
        }
      } else if (applicantId && status === 'submitted' && changes.length) {
        // תיקון בשאלון שכבר בתיק: פרט מזהה שתוקן (שם, טלפון, מייל…) מתעדכן גם בתיק המועמד. בהמלצה לא: שם הוא השם כפי שכתב הממליץ.
        if (form.kind === 'applicant') {
          const patch = {};
          for (const c of changes) { const item = itemById(def, c.itemId); if (item?.role && out.ident[item.role] != null) patch[item.role] = out.ident[item.role]; }
          if (Object.keys(patch).length) await applyIdent(db, applicantId, { ...patch, phones: out.ident.phones, emails: out.ident.emails }, { overwrite: true });
        }
        await recompute(db, applicantId, { now, userId: me.id, extraMissing });
      }
      return { ok: true, id: row.id, status, applicantId, linkState, changed: changes.length, missing: out.missing };
    },

    /**
     * העלאת קובץ בידי הצוות. kind: photo (תמונה של מועמד: נהיית התמונה שבתיק) · attachment (מסמך בתיק) · condition (מסמך של תנאי קבלה)
     * · answer (קובץ לשאלת קובץ או תמונה בטופס שהצוות מקליד: submissionId + itemId, ואז מזהה הקובץ נשלח בתשובות).
     */
    'POST /api/admissions/file': async ({ me, body }) => {
      needAdm(me, 'manage');
      const kind = String(body?.kind ?? '');
      if (!['photo', 'attachment', 'condition', 'answer'].includes(kind)) throw fail(400, 'סוג הקובץ לא מוכר');
      let applicantId = null; let submissionId = null; let itemId = null;
      let accept = kind === 'photo' ? 'image' : 'any';
      let maxBytes = kind === 'photo' ? FILE_LIMITS.photo : FILE_LIMITS.file;
      if (kind === 'answer') {
        const sub = await subRow(db, needId(body.submissionId, 'מזהה טופס שמולא'));
        const def = await definitionFor(db, sub.form_id, sub.form_version);
        const item = itemById(def, needId(body.itemId, 'מזהה שאלה'));
        if (!item || !typeOf(item)?.upload) throw fail(400, 'השאלה הזו אינה שאלה של קובץ או תמונה');
        const n = (await db.query('SELECT count(*)::int AS n FROM adm_files WHERE submission_id = $1', [sub.id])).rows[0].n;
        if (n >= MAX_FILES_PER_SUBMISSION) throw fail(409, 'יש כבר יותר מדי קבצים בטופס הזה');
        submissionId = sub.id; itemId = item.id; applicantId = sub.applicant_id ?? null;
        accept = item.type === 'photo' ? 'image' : (item.accept ?? 'any');
        maxBytes = item.type === 'photo' ? FILE_LIMITS.photo : FILE_LIMITS.file;
      } else {
        applicantId = (await needApplicant(db, needId(body.applicantId, 'מזהה מועמד'))).id;
      }
      const { mime, bytes } = fileFromDataUrl(body.dataUrl, { accept, maxBytes });
      const saved = await db.tx(async q => {
        const f = await saveFile(q, { kind, submissionId, applicantId, questionId: itemId, filename: String(body.filename ?? ''), mime, bytes, createdBy: me.id });
        if (kind === 'photo') await q.query('UPDATE adm_applicants SET photo_file = $2, updated_at = now() WHERE id = $1', [applicantId, f.id]);
        if (applicantId) await logEvent(q, applicantId, kind === 'photo' ? 'photo.set' : 'file.added', { fileId: f.id, kind, filename: f.filename }, { actor: 'staff', userId: me.id });
        if (kind !== 'answer') await admAudit(q, me, 'file.add', f.id, { kind, applicantId, filename: f.filename, size: f.size });
        return f;
      });
      if (kind === 'photo') await recompute(db, applicantId, { now, userId: me.id });
      return { ok: true, file: { ...saved, kind, itemId } };
    },
  };

  return { routes, ...api };
}
