// חיבור וואטסאפ מתוך המערכת (בלי לגעת בהגדרות השרת), וניהול תבניות.
// האדמין מדביק שלושה ערכים מ־Meta: מזהה האפליקציה, סוד האפליקציה, ומפתח גישה קבוע. מכאן המערכת עושה הכל לבד:
// מוצאת את חשבון הוואטסאפ העסקי ואת המספרים, רושמת אצל Meta את כתובת ה־webhook עם מילת אימות שהיא יוצרת,
// ומחברת את האפליקציה לחשבון. הערכים נשמרים בטבלה secrets, מוצפנים, ואינם מוחזרים לדפדפן.
// תבניות: טיוטה נשמרת כאן, נשלחת לאישור של Meta בלחיצה, והמצב שלה (ממתינה / אושרה / נדחתה) מתעדכן מ־Meta.
import { randomBytes } from 'node:crypto';
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { getSecrets, setSecret } from './secrets.mjs';
import { createWhatsApp } from './integrations/whatsapp.mjs';
import { recordFault } from './faults.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const KEYS = ['wa_token', 'wa_app_id', 'wa_app_secret', 'wa_phone_id', 'wa_waba_id', 'wa_verify_token'];
const DIGITS = /^\d{6,25}$/;
const NEEDED_SCOPES = ['whatsapp_business_messaging', 'whatsapp_business_management'];
const CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'];
const STATUS_LABEL = { draft: 'טיוטה', PENDING: 'ממתינה לאישור', APPROVED: 'אושרה', REJECTED: 'נדחתה', PAUSED: 'מושהית', DISABLED: 'מושבתת', IN_APPEAL: 'בערעור' };

const GRAPH_ERRORS = {
  190: 'מפתח הגישה לא תקין או שפג תוקפו. צריך להנפיק מפתח קבוע (System User) ולהדביק אותו מחדש.',
  100: 'Meta דחתה את הבקשה: אחד המזהים לא נכון.',
  10: 'למפתח הגישה חסרה הרשאה לפעולה הזו.',
  200: 'למפתח הגישה חסרה הרשאה לפעולה הזו.',
  2388023: 'כבר קיימת תבנית בשם הזה ובשפה הזו (או שהיא נמחקה בחודש האחרון). צריך שם אחר.',
  2388024: 'כבר קיימת תבנית בשם הזה ובשפה הזו. צריך שם אחר.',
};

/** סיבות הדחייה של Meta, בעברית (מוצגות ליד תבנית שנדחתה, עם "עריכה ושליחה מחדש") */
export const REJECT_REASONS = {
  INVALID_FORMAT: 'מבנה לא תקין: בדרך כלל משתנה ({{1}}) בתחילת ההודעה או בסופה, שני משתנים צמודים, דוגמה חסרה למשתנה, או יותר מדי משתנים ביחס לטקסט הקבוע.',
  INCORRECT_CATEGORY: 'הסוג שנבחר לא מתאים לתוכן (למשל הודעה שיווקית שסומנה "עדכון או שירות"). צריך לבחור סוג אחר או לנסח אחרת.',
  PROMOTIONAL: 'Meta ראתה בנוסח תוכן שיווקי. בתבנית "עדכון או שירות" כותבים רק מידע ענייני, בלי הזמנה, מבצע או קריאה לפעולה שיווקית.',
  ABUSIVE_CONTENT: 'Meta סברה שהנוסח פוגעני או מפר את המדיניות שלה.',
  SCAM: 'Meta חשדה שההודעה מטעה (למשל בקשה לפרטים אישיים או קישור חשוד).',
  TAG_CONTENT_MISMATCH: 'השפה או הסוג שהוגדרו לא תואמים לתוכן ההודעה.',
  CATEGORY_NOT_AVAILABLE: 'הסוג שנבחר לא זמין לחשבון הזה.',
  NONE: null,
};
export const rejectReason = r => (r == null ? null : Object.hasOwn(REJECT_REASONS, r) ? REJECT_REASONS[r] : String(r));

/**
 * תבנית הבוט לבקשות אישור מחוץ לחלון 24 השעות: התלמיד, הבקשה, והקוד (3 ספרות) שעונים איתו.
 * Round 22: no requests for approval through the bot (docs/decisions.md), so this template is no longer created here, and the
 * background job never submits it to Meta (a draft or a "pending" row of it is skipped). A row already in wa_templates, and the
 * template already at Meta, stay as they are. Only its name is used (NOT_SENT).
 */
export const BOT_TEMPLATE = {
  // גרסה 2: הגרסה הראשונה נדחתה ב־Meta כ"קטגוריה שגויה" (INCORRECT_CATEGORY), כנראה כי "להשיב עם המספר" נראה להם כמו קוד אימות.
  // כאן המספר הוא מספר הבקשה, והנוסח הוא עדכון עבודה רגיל.
  name: 'bot_bakasha_leishur_v2', language: 'he', category: 'UTILITY',
  body: 'עדכון ממערכת הרישום: התקבלה בקשה מספר {{3}} לגבי התלמיד {{1}}.\nפרטי הבקשה: {{2}}\nכדי לאשר את הבקשה, יש להשיב להודעה זו ולציין את מספר הבקשה. אפשר גם לכתוב תיקון ולציין בו את מספר הבקשה.\nהבקשה בתוקף שלושה ימים.',
  examples: ['ישראל ישראלי', 'אביו כתב שהבן חולה היום. הוצע אישור להיום, סיבה: מחלה.', '417'],
};

/** templates the background job never creates or submits (round 22: the bot's template for the removed requests) */
const NOT_SENT = [BOT_TEMPLATE.name];

/** כל כמה זמן לבדוק את המצב של התבניות אצל Meta: כל 30 שניות כשיש תבנית שממתינה לאישור, אחרת כל 15 דקות */
export const POLL_PENDING_MS = 30_000;
export const POLL_IDLE_MS = 15 * 60_000;
export const templatePollDelay = pending => (pending > 0 ? POLL_PENDING_MS : POLL_IDLE_MS);
/** תבנית "ממתינה" ש־Meta לא מכירה נשלחת שוב רק אחרי 10 דקות מהשליחה הקודמת, ולכל היותר 10 בכל סבב */
export const RESUBMIT_AFTER_MS = 10 * 60_000;
export const RESUBMIT_MAX = 10;

/** מספר המשתנים בתבנית ({{1}} {{2}} ...), ובדיקה שהם רצופים מ־1 */
export function templateVariables(body) {
  const found = [...String(body ?? '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m => Number(m[1]));
  const max = found.length ? Math.max(...found) : 0;
  const ok = Array.from({ length: max }, (_, i) => i + 1).every(n => found.includes(n));
  return { count: max, ok };
}

/** בדיקת תבנית לפי הכללים של Meta, לפני שמירה. מחזיר הודעת שגיאה או null. */
export function templateProblem({ name, language, category, body, examples }) {
  if (!/^[a-z0-9_]{1,200}$/.test(String(name ?? ''))) return 'שם התבנית: אותיות קטנות באנגלית, ספרות וקו תחתון בלבד (למשל ishur_nesia).';
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(String(language ?? ''))) return 'שפה לא תקינה (למשל he או en_US).';
  if (!CATEGORIES.includes(category)) return 'סוג התבנית לא תקין.';
  // round 15: a sign-in code template (AUTHENTICATION). Meta writes its text itself ("<code> is your verification code", in the
  // template's language), with a security line, the expiry and a copy-code button; our own wording is not allowed in this category.
  if (category === 'AUTHENTICATION') return null;
  const text = String(body ?? '').trim();
  if (text.length < 5) return 'נוסח התבנית קצר מדי.';
  if (text.length > 1024) return 'נוסח התבנית ארוך מדי (עד 1,024 תווים).';
  const v = templateVariables(text);
  if (!v.ok) return 'המשתנים צריכים להיות רצופים: {{1}}, {{2}}, {{3}} וכן הלאה.';
  if (/^\s*\{\{\d+\}\}/.test(text) || /\{\{\d+\}\}\s*$/.test(text)) return 'תבנית לא יכולה להתחיל או להסתיים במשתנה. צריך מילה לפניו ואחריו.';
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(text)) return 'בין שני משתנים צריך להיות טקסט.';
  if (/\n{3,}/.test(text)) return 'לא יותר משתי ירידות שורה ברצף.';
  // Meta rejects a template whose variables outweigh its fixed text (several of ours were, with 4-5 variables in a short message)
  const words = text.replace(/\{\{\s*\d+\s*\}\}/g, ' ').split(/\s+/).filter(w => /[\p{L}\d]/u.test(w)).length;
  if (v.count && words < v.count * 2 + 1) return `יש יותר מדי משתנים לאורך ההודעה (${v.count} משתנים ו־${words} מילים קבועות). Meta דוחה תבנית כזו. כדאי להוסיף טקסט קבוע או לאחד משתנים.`;
  if (v.count && (!Array.isArray(examples) || examples.length !== v.count || examples.some(e => !String(e ?? '').trim()))) return `צריך דוגמה לכל משתנה (${v.count}), כדי ש־Meta תבין מה ייכנס במקומו.`;
  return null;
}

/**
 * @param {{ db: any, cipher: any, module: { setClient: (c: any) => void, client: () => any }, env: boolean, fetchImpl?: typeof fetch, version?: string }} deps
 */
export function waSetup({ db, cipher, module, env = false, fetchImpl = fetch, version = process.env.WHATSAPP_API_VERSION || 'v24.0', now = () => Date.now() }) {
  const base = `https://graph.facebook.com/${version}`;
  // אבחון לאדמין: מתי הצליחה הבדיקה האחרונה מול Meta, וכמה תבניות Meta החזירה
  const diag = { lastRefreshAt: null, remoteCount: null, lastError: null, lastErrorAt: null, nextCheckMs: null };
  const origin = req => `${String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]}://${req.headers.host}`;

  async function graph(method, path, { token, query, json, form } = {}) {
    const url = new URL(`${base}/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetchImpl(url, { method, signal: AbortSignal.timeout(20_000),
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(json ? { body: JSON.stringify(json) } : form ? { body: new URLSearchParams(form) } : {}) });
    } catch { throw fail(502, 'לא הצלחנו להתחבר ל־Meta כרגע. נסה שוב.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const e = data.error ?? {};
      throw Object.assign(fail(502, GRAPH_ERRORS[e.error_subcode] ?? GRAPH_ERRORS[e.code] ?? `Meta דחתה את הבקשה${e.code ? ` (קוד ${e.code})` : ''}${e.error_user_msg ? `: ${String(e.error_user_msg).slice(0, 200)}` : ''}.`), { graphCode: e.code ?? null });
    }
    return data;
  }

  /** בהפעלת השרת, ואחרי כל שמירה: אם החיבור הוגדר מתוך המערכת, בונים ממנו את הלקוח */
  async function load() {
    if (env) return 'env';
    const s = await getSecrets(db, cipher, KEYS);
    if (!s.wa_token || !s.wa_phone_id) { module.setClient(null); return null; }
    module.setClient(createWhatsApp({ token: s.wa_token, phoneId: s.wa_phone_id, wabaId: s.wa_waba_id ?? undefined, appId: s.wa_app_id ?? undefined, appSecret: s.wa_app_secret ?? undefined, verifyToken: s.wa_verify_token ?? undefined, version, fetchImpl }));
    return 'db';
  }

  /** מה המפתח מאפשר, ואילו חשבונות ומספרים הוא רואה */
  async function inspect({ token, appId, appSecret, wabaId = null }) {
    const info = (await graph('GET', 'debug_token', { query: { input_token: token, access_token: `${appId}|${appSecret}` } })).data ?? {};
    if (!info.is_valid) throw fail(400, 'מפתח הגישה לא תקין (או שהוא שייך לאפליקציה אחרת).');
    if (String(info.app_id) !== String(appId)) throw fail(400, 'מפתח הגישה שייך לאפליקציה אחרת מזו שהוזנה.');
    const scopes = info.scopes ?? [];
    const ids = new Set(wabaId ? [String(wabaId)] : []);
    for (const g of info.granular_scopes ?? []) if (NEEDED_SCOPES.includes(g.scope)) for (const id of g.target_ids ?? []) ids.add(String(id));
    // A token without target ids (access to the whole business): look up the business's WhatsApp accounts
    if (!ids.size) {
      const businesses = await graph('GET', 'me/businesses', { token, query: { fields: 'id', limit: '20' } }).then(r => r.data ?? [], () => []);
      for (const b of businesses) {
        for (const edge of ['owned_whatsapp_business_accounts', 'client_whatsapp_business_accounts']) {
          const list = await graph('GET', `${b.id}/${edge}`, { token, query: { fields: 'id', limit: '50' } }).then(r => r.data ?? [], () => []);
          for (const w of list) ids.add(String(w.id));
        }
      }
    }
    const accounts = [];
    for (const id of ids) {
      try {
        const [acc, phones] = await Promise.all([graph('GET', id, { token, query: { fields: 'id,name' } }),
          graph('GET', `${id}/phone_numbers`, { token, query: { fields: 'id,display_phone_number,verified_name,quality_rating,code_verification_status,name_status,status' } })]);
        accounts.push({ id, name: acc.name ?? null, phones: (phones.data ?? []).map(p => ({ id: p.id, number: p.display_phone_number, name: p.verified_name ?? null, status: p.status ?? null, verified: p.code_verification_status ?? null, nameStatus: p.name_status ?? null,
          test: /^\+?1 ?\(?555\)?/.test(String(p.display_phone_number ?? '')) })) });
      } catch (error) { accounts.push({ id, name: null, phones: [], error: error.message }); }
    }
    return { tokenType: info.type ?? null, permanent: !info.expires_at, expiresAt: info.expires_at ? new Date(info.expires_at * 1000).toISOString() : null,
      scopes, missing: NEEDED_SCOPES.filter(s => !scopes.includes(s)), accounts };
  }

  const clean = body => {
    const token = String(body.token ?? '').trim();
    const appId = String(body.appId ?? '').trim();
    const appSecret = String(body.appSecret ?? '').trim();
    if (!DIGITS.test(appId)) throw fail(400, 'מזהה האפליקציה (App ID) הוא מספר, למשל 1349042067253667.');
    if (!/^[a-f0-9]{24,64}$/i.test(appSecret)) throw fail(400, 'סוד האפליקציה (App secret) לא נראה תקין. מעתיקים אותו מ־App settings ← Basic.');
    if (token.length < 80 || /\s/.test(token)) throw fail(400, 'מפתח הגישה לא נראה תקין. מעתיקים את כולו, בלי רווחים.');
    return { token, appId, appSecret };
  };

  const routes = {
    'GET /api/wa/setup': async ({ me, req }) => {
      need(me, 'settings.manage');
      const s = env ? {} : await getSecrets(db, cipher, KEYS);
      return { source: env ? 'env' : s.wa_token && s.wa_phone_id ? 'db' : null, appId: s.wa_app_id ?? null, phoneId: s.wa_phone_id ?? null, wabaId: s.wa_waba_id ?? null,
        hasToken: !!s.wa_token, hasAppSecret: !!s.wa_app_secret, callbackUrl: `${origin(req)}/api/wa/webhook` };
    },

    // שלב 1: בדיקת הערכים, והצגת החשבונות והמספרים שהמפתח רואה. לא נשמר דבר.
    'POST /api/wa/setup/check': async ({ me, body }) => {
      need(me, 'settings.manage');
      if (env) throw fail(409, 'וואטסאפ מוגדר בהגדרות השרת. כדי לחבר מתוך המערכת צריך קודם להסיר משם את WHATSAPP_TOKEN.');
      const c = clean(body);
      const wabaId = body.wabaId && DIGITS.test(String(body.wabaId)) ? String(body.wabaId) : null;
      return inspect({ ...c, wabaId });
    },

    // שלב 2: שמירה, רישום ה־webhook אצל Meta, וחיבור האפליקציה לחשבון. כל שלב מדווח בנפרד.
    'POST /api/wa/setup/save': async ({ me, body, req }) => {
      need(me, 'settings.manage');
      if (env) throw fail(409, 'וואטסאפ מוגדר בהגדרות השרת.');
      const c = clean(body);
      const wabaId = String(body.wabaId ?? '');
      const phoneId = String(body.phoneId ?? '');
      if (!DIGITS.test(wabaId) || !DIGITS.test(phoneId)) throw fail(400, 'צריך לבחור חשבון ומספר');
      const seen = await inspect({ ...c, wabaId });
      if (!seen.accounts.some(a => a.id === wabaId && a.phones.some(p => p.id === phoneId))) throw fail(400, 'המספר שנבחר לא שייך לחשבון הזה, או שלמפתח אין גישה אליו.');
      const verifyToken = randomBytes(24).toString('base64url');
      for (const [key, value] of [['wa_token', c.token], ['wa_app_id', c.appId], ['wa_app_secret', c.appSecret], ['wa_waba_id', wabaId], ['wa_phone_id', phoneId], ['wa_verify_token', verifyToken]]) await setSecret(db, cipher, key, value, me.id);
      await load();                                  // מעכשיו השרת עונה לבדיקת האימות של Meta עם המילה החדשה
      const steps = [];
      const step = async (key, label, run) => { try { await run(); steps.push({ key, label, ok: true }); } catch (error) { steps.push({ key, label, ok: false, error: error.message }); } };
      await step('webhook', 'רישום כתובת ההודעות הנכנסות אצל Meta', () => graph('POST', `${c.appId}/subscriptions`, { form: { object: 'whatsapp_business_account', callback_url: `${origin(req)}/api/wa/webhook`, verify_token: verifyToken, fields: 'messages', access_token: `${c.appId}|${c.appSecret}` } }));
      await step('subscribe', 'חיבור האפליקציה לחשבון הוואטסאפ העסקי', () => graph('POST', `${wabaId}/subscribed_apps`, { token: c.token }));
      const pin = String(body.pin ?? '').trim();
      if (pin) {
        if (!/^\d{6}$/.test(pin)) steps.push({ key: 'register', label: 'רישום המספר', ok: false, error: 'קוד האימות הדו־שלבי הוא שש ספרות.' });
        else await step('register', 'רישום המספר לשליחה דרך ה־API', () => graph('POST', `${phoneId}/register`, { token: c.token, json: { messaging_product: 'whatsapp', pin } }));
      }
      await audit(db, { userId: me.id, action: 'wa.setup', entity: 'settings', after: { wabaId, phoneId, steps: steps.map(s => `${s.key}:${s.ok ? 'ok' : 'failed'}`) } });
      return { ok: steps.every(s => s.ok), steps };
    },

    'POST /api/wa/setup/clear': async ({ me }) => {
      need(me, 'settings.manage');
      if (env) throw fail(409, 'וואטסאפ מוגדר בהגדרות השרת.');
      for (const key of KEYS) await setSecret(db, cipher, key, null);
      module.setClient(null);
      await audit(db, { userId: me.id, action: 'wa.setup.clear', entity: 'settings' });
      return { ok: true };
    },

    // ===== תבניות =====
    /** כל התבניות: מה שאצל Meta (בכל מצב), והטיוטות שעוד לא נשלחו לאישור */
    'GET /api/wa/templates/manage': async ({ me }) => {
      need(me, 'messages.send');
      const local = (await db.query('SELECT * FROM wa_templates ORDER BY updated_at DESC')).rows;
      const client = module.client();
      let remote = [];
      let error = null;
      if (client?.allTemplates) {
        try { remote = await client.allTemplates(); diag.lastRefreshAt = new Date(now()).toISOString(); diag.remoteCount = remote.length; diag.lastError = null; }
        catch (e) { error = String(e.message).slice(0, 200); diag.lastError = error; diag.lastErrorAt = new Date(now()).toISOString(); }
      }
      // מצב שהתעדכן אצל Meta נשמר גם כאן
      for (const t of remote) {
        const mine = local.find(l => l.name === t.name && l.language === t.language);
        if (mine && (mine.status !== t.status || mine.reason !== (t.reason ?? null))) {
          await db.query('UPDATE wa_templates SET status = $2, reason = $3, meta_id = $4, updated_at = now() WHERE id = $1', [mine.id, t.status, t.reason ?? null, t.id ?? mine.meta_id]);
          mine.status = t.status; mine.reason = t.reason ?? null;
        }
      }
      const key = t => `${t.name}|${t.language}`;
      const known = new Set(remote.map(key));
      const list = [
        ...remote.map(t => { const mine = local.find(l => key(l) === key(t)); return { id: mine?.id ? Number(mine.id) : null, name: t.name, language: t.language, category: t.category, body: t.body, params: t.params, examples: mine?.examples ?? [],
          status: t.status, statusLabel: STATUS_LABEL[t.status] ?? t.status, reason: t.reason ?? null, reasonText: t.status === 'REJECTED' ? rejectReason(t.reason) : null, atMeta: true }; }),
        ...local.filter(l => !known.has(key(l))).map(l => ({ id: Number(l.id), name: l.name, language: l.language, category: l.category, body: l.body, params: templateVariables(l.body).count, examples: l.examples ?? [],
          status: l.status, statusLabel: STATUS_LABEL[l.status] ?? l.status, reason: l.reason, reasonText: l.status === 'REJECTED' ? rejectReason(l.reason) : null, atMeta: false, submittedAt: l.submitted_at ?? null })),
      ];
      const pending = local.filter(l => (l.status === 'PENDING' || l.status === 'IN_APPEAL') && !NOT_SENT.includes(l.name)).length;   // round 22: see NOT_SENT
      return { configured: !!client, demo: !!client?.demo, canSubmit: can(me, 'settings.manage'), templates: list, error,
        // אבחון קטן לאדמין: כמה תבניות Meta החזירה, מתי הבדיקה האחרונה הצליחה, וכל כמה זמן בודקים עכשיו
        diagnostic: can(me, 'settings.manage') ? { remoteCount: diag.remoteCount, lastRefreshAt: diag.lastRefreshAt, lastError: diag.lastError, lastErrorAt: diag.lastErrorAt, pending,
          checkEverySeconds: templatePollDelay(pending) / 1000 } : null };
    },

    'POST /api/wa/templates/save': async ({ me, body }) => {
      need(me, 'messages.send');
      const t = { name: String(body.name ?? '').trim().toLowerCase(), language: String(body.language ?? 'he').trim(), category: String(body.category ?? 'UTILITY').toUpperCase(), body: String(body.body ?? '').trim(),
        examples: Array.isArray(body.examples) ? body.examples.map(e => String(e ?? '').trim().slice(0, 200)) : [] };
      const problem = templateProblem(t);
      if (problem) throw fail(400, problem);
      let id = body.id ? Number(body.id) : null;
      let renamed = null;
      if (id) {
        const cur = (await db.query('SELECT status, name FROM wa_templates WHERE id = $1', [id])).rows[0];
        if (!cur) throw fail(404, 'התבנית לא נמצאה');
        if (['draft', 'REJECTED'].includes(cur.status)) {
          await db.query("UPDATE wa_templates SET name = $2, language = $3, category = $4, body = $5, examples = $6, status = 'draft', reason = NULL, updated_at = now() WHERE id = $1", [id, t.name, t.language, t.category, t.body, JSON.stringify(t.examples)]);
        } else {
          // תבנית שכבר נשלחה (או אושרה) לא משתנה אצל Meta: העריכה נשמרת ונשלחת כתבנית חדשה, עם מספר גרסה בשם
          const base = t.name.replace(/_v\d+$/, '');
          const taken = new Set((await db.query('SELECT name FROM wa_templates WHERE language = $1', [t.language])).rows.map(r => r.name));
          let n = 2; while (taken.has(`${base}_v${n}`)) n += 1;
          renamed = `${base}_v${n}`.slice(0, 60);
          id = null; t.name = renamed;
        }
      }
      if (!id) {
        const row = (await db.query(`INSERT INTO wa_templates (name, language, category, body, examples, created_by) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (name, language) DO NOTHING RETURNING id`, [t.name, t.language, t.category, t.body, JSON.stringify(t.examples), me.id])).rows[0];
        if (!row) throw fail(409, 'כבר קיימת תבנית בשם הזה ובשפה הזו.');
        id = Number(row.id);
      }
      // נשלחת לאישור של Meta מיד (אלא אם נשמרה במפורש כטיוטה). אם Meta לא זמינה, נשארת טיוטה עם הסיבה, ונשלחת שוב ברקע
      let submitted = null, submitError = null;
      if (body.draftOnly !== true) {
        try { submitted = await submitTemplate(id, me.id); } catch (error) { submitError = String(error.message).slice(0, 300); }
      }
      return { ok: true, id, renamed, submitted, submitError };
    },

    // שליחה לאישור של Meta (גם ידנית, למשל אחרי דחייה). האישור עצמו לוקח בין דקות ליום, והמצב מתעדכן לבד.
    'POST /api/wa/templates/submit': async ({ me, body }) => {
      need(me, 'messages.send');
      const t = (await db.query('SELECT status FROM wa_templates WHERE id = $1', [Number(body.id)])).rows[0];
      if (!t) throw fail(404, 'התבנית לא נמצאה');
      if (!['draft', 'REJECTED'].includes(t.status)) throw fail(409, 'התבנית כבר נשלחה לאישור.');
      const status = await submitTemplate(Number(body.id), me.id);
      return { ok: true, status };
    },

    'POST /api/wa/templates/delete': async ({ me, body }) => {
      need(me, 'messages.send');
      const t = (await db.query('SELECT id, status FROM wa_templates WHERE id = $1', [Number(body.id)])).rows[0];
      if (!t) throw fail(404, 'התבנית לא נמצאה');
      if (!['draft', 'REJECTED'].includes(t.status)) throw fail(409, 'תבנית שנשלחה לאישור מוחקים במסך הניהול של וואטסאפ אצל Meta.');
      await db.query('DELETE FROM wa_templates WHERE id = $1', [t.id]);
      return { ok: true };
    },
  };

  /** תבנית אחת לאישור של Meta. זורק שגיאה מובנת אם וואטסאפ לא מחובר או ש־Meta סירבה. */
  async function submitTemplate(id, userId) {
    const client = module.client();
    if (!client?.createTemplate) throw fail(503, 'וואטסאפ עדיין לא חובר, ולכן התבנית נשמרה כטיוטה ותישלח לאישור כשיחובר.');
    const t = (await db.query('SELECT * FROM wa_templates WHERE id = $1', [id])).rows[0];
    if (!t) throw fail(404, 'התבנית לא נמצאה');
    const problem = templateProblem({ ...t, examples: t.examples ?? [] });
    if (problem) throw fail(400, problem);
    let r;
    const at = new Date(now());
    try { r = await client.createTemplate({ name: t.name, language: t.language, category: t.category, body: t.body, examples: t.examples ?? [] }); }
    catch (error) {
      // גם ניסיון שנכשל נרשם (submitted_at), כדי שהשליחה החוזרת ברקע תחכה 10 דקות ולא תציף את Meta
      await db.query("UPDATE wa_templates SET reason = CASE WHEN status = 'draft' THEN $2 ELSE reason END, submitted_at = $3, updated_at = now() WHERE id = $1", [id, `לא נשלחה: ${String(error.message).slice(0, 250)}`, at]);
      throw fail(502, String(error.message).slice(0, 300));
    }
    await db.query('UPDATE wa_templates SET status = $2, meta_id = $3, reason = NULL, submitted_at = $4, updated_at = now() WHERE id = $1', [t.id, r.status ?? 'PENDING', r.id ?? null, at]);
    await audit(db, { userId, action: 'wa.template.submit', entity: 'wa_template', entityId: String(t.id), after: { name: t.name, language: t.language, category: t.category } });
    kick();                                          // יש תבנית שממתינה: בדיקת המצב עוברת ל־30 שניות
    return r.status ?? 'PENDING';
  }

  /**
   * ברקע (כל כמה דקות): המצב של כל תבנית מתעדכן מ־Meta (אושרה / נדחתה), וטיוטות שלא נשלחו (למשל כש־Meta לא הייתה זמינה) נשלחות שוב.
   * מחזיר כמה תבניות השתנו.
   */
  async function refreshTemplates() {
    const client = module.client();
    if (!client?.allTemplates) return 0;
    let changed = 0;
    let remote;
    try { remote = await client.allTemplates(); }               // בקשה אחת ל־Meta בכל בדיקה
    catch (error) { diag.lastError = String(error.message).slice(0, 200); diag.lastErrorAt = new Date(now()).toISOString(); throw error; }
    diag.lastRefreshAt = new Date(now()).toISOString(); diag.remoteCount = remote.length; diag.lastError = null;
    for (const t of remote) {
      const r = await db.query('UPDATE wa_templates SET status = $3, reason = $4, meta_id = COALESCE($5, meta_id), updated_at = now() WHERE name = $1 AND language = $2 AND (status IS DISTINCT FROM $3 OR reason IS DISTINCT FROM $4) RETURNING id',
        [t.name, t.language, t.status, t.reason ?? null, t.id ?? null]);
      changed += r.rows.length;
    }
    const cutoff = new Date(now() - RESUBMIT_AFTER_MS);
    // תבנית שמסומנת כאן "ממתינה" אבל Meta לא מכירה אותה בכלל (למשל נשלחה כשהחשבון היה חסום): נשלחת שוב.
    // רק כשהרשימה של Meta נקראה במלואה, רק אחרי 10 דקות מהשליחה הקודמת, ועד 10 תבניות בכל סבב. כל כישלון נרשם ביומן התקלות עם השגיאה של Meta.
    if (remote.complete !== false) {
      const known = new Set(remote.map(t => `${t.name}|${t.language}`));
      const lost = (await db.query("SELECT id, name, language, created_by FROM wa_templates WHERE status = 'PENDING' AND COALESCE(submitted_at, updated_at) < $1 ORDER BY COALESCE(submitted_at, updated_at), id", [cutoff])).rows
        .filter(t => !known.has(`${t.name}|${t.language}`) && !NOT_SENT.includes(t.name)).slice(0, RESUBMIT_MAX);
      for (const t of lost) {
        try { await submitTemplate(Number(t.id), t.created_by ?? null); changed += 1; }
        catch (error) {
          console.error('wa template resubmit', t.name, error.message);
          await recordFault(db, { kind: 'whatsapp', severity: 'warn', summary: `תבנית הוואטסאפ ${t.name} לא נמצאה אצל Meta ונשלחה שוב, אבל Meta לא קיבלה אותה.`,
            details: { template: t.name, language: t.language, error: String(error.message).slice(0, 300) } }).catch(() => {});
        }
      }
    }
    // טיוטות שלא נשלחו (וואטסאפ לא היה זמין): שוב, אבל לא יותר מפעם ב־10 דקות לכל טיוטה
    for (const d of (await db.query("SELECT id, created_by FROM wa_templates WHERE status = 'draft' AND reason LIKE 'לא נשלחה:%' AND COALESCE(submitted_at, updated_at) < $1 AND NOT (name = ANY($2::text[])) ORDER BY id LIMIT 20", [cutoff, NOT_SENT])).rows) {
      try { await submitTemplate(Number(d.id), d.created_by ?? null); changed += 1; } catch { /* ננסה שוב בפעם הבאה */ }
    }
    return changed;
  }

  // ===== בדיקת המצב ברקע: כל 30 שניות כשיש תבנית שממתינה לאישור, אחרת כל 15 דקות =====
  let timer = null, timers = { set: setTimeout, clear: clearTimeout }, running = false;
  // round 22: a "pending" row of a template that is never sent (NOT_SENT) does not count: it would keep the check at every 30 seconds
  const pendingCount = async () => Number((await db.query("SELECT count(*)::int AS n FROM wa_templates WHERE status IN ('PENDING', 'IN_APPEAL') AND NOT (name = ANY($1::text[]))", [NOT_SENT])).rows[0]?.n ?? 0);
  function schedule(ms) {
    if (!running) return;
    timers.clear(timer);
    diag.nextCheckMs = ms;
    timer = timers.set(tick, ms);
    timer?.unref?.();
  }
  async function tick() {
    try { if (module.client()?.allTemplates) await refreshTemplates(); } catch (error) { console.error('wa templates', error.message); }
    let pending = 0;
    try { pending = await pendingCount(); } catch { /* נשארים בקצב האיטי */ }
    schedule(templatePollDelay(pending));
    return pending;
  }
  /** התחלת הבדיקה ברקע (server.mjs). timers: להחלפה בבדיקות */
  function startPolling({ timers: t = null, firstDelay = 60_000 } = {}) {
    if (t) timers = t;
    running = true;
    schedule(firstDelay);
  }
  function stopPolling() { running = false; timers.clear(timer); timer = null; }
  /** תבנית נשלחה לאישור: הבדיקה הבאה בעוד 30 שניות (ולא בעוד 15 דקות) */
  function kick() { if (running && (diag.nextCheckMs ?? Infinity) > POLL_PENDING_MS) schedule(POLL_PENDING_MS); }

  return { routes, load, inspect, refreshTemplates, startPolling, stopPolling, tick, diag };
}
