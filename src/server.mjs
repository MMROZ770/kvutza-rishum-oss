// שרת מערכת הרישום.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { brotliCompress, gzip, constants as zlibConst } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { newCode, newId, sha256, verifyPassword, hashPassword } from './security.mjs';
import { loadPrincipal, createSession, sessionByKey, endSession, endRevokedSession, rosterFor, audit } from './store.mjs';
import { accountSecurity, revokeSessions } from './account-security.mjs';
import { authGuard } from './auth-guard.mjs';
import { createThrottle, RULES, RATES, maskIdent } from './throttle.mjs';
import { createTurnstile } from './turnstile.mjs';
import { guardReadOnly } from './readonly.mjs';
import { declarationRoutes, declarationsForRoster } from './declarations.mjs';
import { evantHook } from './evant-hook.mjs';
import { waSetup } from './wa-setup.mjs';
import { sheetsRoutes } from './sheets.mjs';
import { liveSheet } from './live-sheet.mjs';
import { backupJob } from './backup.mjs';
import { smsBot } from './bot.mjs';
import { demoEvantGroups } from './bot-access.mjs';
import { featureRoutes, disabledFeatures } from './features.mjs';
import { ingestEvents, confirmStored } from './marks.mjs';
import { createApproval, cancelApproval, updateApproval, restoreApproval } from './approvals.mjs';
import { staffRoutes } from './staff.mjs';
import { dashboardRoutes } from './dashboard.mjs';
import { messageRoutes } from './messages.mjs';
import { peopleRoutes } from './people.mjs';
import { logRoutes } from './logs.mjs';
import { documentRoutes } from './documents.mjs';
import { mailRoutes } from './mail.mjs';
import { mailBounces } from './mail-bounces.mjs';
import { smsRoutes } from './sms.mjs';
import { smartRoutes } from './smart.mjs';
import { aiRoutes, createDemoAi } from './ai.mjs';
import { createDemoMailService } from './integrations/mail-service.mjs';
import { createMcp } from './mcp.mjs';
import { can, PERMISSIONS } from './permissions.mjs';
import { localDate, hebrewDate } from './schedule.mjs';
import { cacheFor } from './cache.mjs';
import { intlPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { createAltcha } from './altcha.mjs';   // round 15: the invisible proof of work before a sign-in code (no third-party script)
import { syncRoutes } from './sync.mjs';
import { integrationRoutes } from './integration.mjs';
import { filterRoutes } from './filters.mjs';
import { eventRoutes } from './events.mjs';
import { groupSettingsRoutes } from './group-settings.mjs';
import { sederRulesRoutes } from './seder-rules.mjs';   // round 23: the seder time rules, and a seder's own season
import { androidRoutes, ANDROID_BIG_BODY } from './android.mjs';
import { meshRoutes, meshLimits } from './mesh.mjs';
import { tabletSigninRoutes, checkSigninMethod, allCodes, SITE_IDLE_SERVER_MS, boundPhoneIdle } from './tablet-signin.mjs';
import { createLive } from './live.mjs';
import { whatsappModule, demoWhatsApp } from './whatsapp.mjs';
import { personalModule } from './personal.mjs';
import { studentRecordRoutes } from './student-records.mjs';
import { binRoutes } from './recycle-bin.mjs';
import { importRoutes, STUDENT_BIG_BODY } from './student-import.mjs';
import { extrasRoutes } from './extras.mjs';
import { gradeRoutes } from './grades.mjs';                 // round 10: grades for the students database, sheet import
import { aiHistoryModule } from './ai-history.mjs';         // round 10: AI conversation history and retention
import { trackingModule } from './tracking.mjs';
import { chavrutaRoutes } from './chavrutas.mjs';
import { studyRoutes } from './study.mjs';
import { attendanceText } from './attendance-text.mjs';
import { admissionsModule, ADM_BIG_BODY } from './admissions.mjs';   // round 12: new-students admission (public forms, applicants pipeline)
import { portalModule } from './portal-admin.mjs';             // round 12: the parents' portal reads and writes only through here
import { guardReviewer, reviewerOn } from './play-reviewer.mjs';     // round 22: the Google Play reviewer account (read-only, its test group)
import { playReviewerRoutes } from './play-reviewer-routes.mjs';
import { waCodesSaved, waCodesRoutes, codeChannels, sendEach } from './wa-codes.mjs';   // round 22: "קודי אימות גם בוואטסאפ", one switch for the three places
import { sendQueue, SEND_QUEUE } from './send-queue.mjs';   // task 4.13: scheduled sends, one queue for every channel

const MAINTENANCE_FILES = new Set(['/portal-maintenance.html', '/portal-maintenance.css', '/logo-160.png']);
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
// בקשות שמותר להן גוף גדול (העלאת תמונה או מסמך)
const BIG_BODY = new Set(['POST /api/wa/profile', 'POST /api/smart/import', 'POST /api/export/sheets', 'POST /api/ai/chat', 'POST /api/student/photo', 'POST /api/documents/upload', 'POST /api/mail/send', 'POST /api/events/scan', 'POST /api/grades/sheet',
  'POST /api/scheduled-sends/update']);   // a scheduled e-mail's attachments
for (const route of STUDENT_BIG_BODY) BIG_BODY.add(route);       // ייבוא תלמידים מקובץ, ותלמיד חדש עם תמונה
for (const route of ANDROID_BIG_BODY) BIG_BODY.add(route);       // a new version of the Android app (APK) uploaded from Admin -> Tablets
for (const route of ADM_BIG_BODY) BIG_BODY.add(route);           // round 12, admissions: scanned introduction forms, files on an applicant's card
// רשימה סגורה של הקבצים בתיקיית public, שנקבעת בהפעלה. אין גישה לשום קובץ אחר.
/** Public pages that are not part of the app (privacy policy, data deletion): served, but not cached as part of the offline shell */
const PUBLIC_PAGES = new Set(['/privacy.html', '/data-deletion.html', '/legal.css']);
const STATIC = new Set(readdirSync(PUBLIC, { recursive: true, withFileTypes: true })
  .filter(d => d.isFile() && d.name !== 'index.html')
  .map(d => '/' + path.relative(PUBLIC, path.join(d.parentPath ?? d.path, d.name)).split(path.sep).join('/')));
const COMPRESSIBLE = /\.(html|mjs|js|css|json|webmanifest|svg)$/;
const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
const etagOf = buffer => `"${createHash('sha1').update(buffer).digest('base64url')}"`;

/** דחיסה לפי מה שהדפדפן מקבל. תשובות קטנות לא נדחסות. */
async function compress(req, buffer, quality = 4) {
  if (buffer.length < 900) return null;
  const accept = String(req.headers['accept-encoding'] ?? '');
  if (/\bbr\b/.test(accept)) return { encoding: 'br', body: await brotli(buffer, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: quality, [zlibConst.BROTLI_PARAM_SIZE_HINT]: buffer.length } }) };
  if (/\bgzip\b/.test(accept)) return { encoding: 'gzip', body: await gz(buffer, { level: 6 }) };
  return null;
}

/**
 * קובצי האפליקציה. בייצור הם נטענים לזיכרון פעם אחת (כולל גרסה דחוסה), ובהדגמה נקראים מהדיסק בכל בקשה.
 * מזהה הגרסה (build) מחושב מתוכן כל הקבצים, ומוזרק ל־sw.js: כך הדפדפן יודע מתי יש גרסה חדשה,
 * ובכל שאר הזמן פותח את האפליקציה מהעותק ששמור במכשיר, בלי להמתין לרשת.
 */
function staticStore(keep) {
  const entries = new Map();
  let info = null;
  const names = () => ['index.html', ...[...STATIC].map(p => p.slice(1))].sort();
  async function buildInfo() {
    if (info && keep) return info;
    const hash = createHash('sha1');
    for (const name of names()) { if (name === 'sw.js') continue; hash.update(name); hash.update(await readFile(path.join(PUBLIC, name))); }
    info = { build: hash.digest('hex').slice(0, 12), shell: ['/', ...[...STATIC].filter(p => p !== '/sw.js' && p !== '/icon-512.png' && !p.startsWith('/portal-maintenance') && !PUBLIC_PAGES.has(p))].sort() };
    return info;
  }
  async function entry(name) {
    if (keep && entries.has(name)) return entries.get(name);
    let body = await readFile(path.join(PUBLIC, name));
    if (name === 'sw.js') {
      const { build, shell } = await buildInfo();
      body = Buffer.from(body.toString('utf8').replace('__BUILD__', build).replace("'__SHELL__'", JSON.stringify(shell)));
    }
    const e = { body, etag: etagOf(body), type: TYPES[path.extname(name)] ?? 'application/octet-stream', packed: new Map(), compressible: COMPRESSIBLE.test(name) };
    if (keep) entries.set(name, e);
    return e;
  }
  return {
    buildInfo,
    async send(req, res, name) {
      const e = await entry(name);
      const headers = { 'Content-Type': e.type, ETag: e.etag, Vary: 'Accept-Encoding',
        'Cache-Control': /\.(woff2|png)$/.test(name) ? 'public, max-age=604800' : 'no-cache' };
      if (req.headers['if-none-match'] === e.etag) { res.writeHead(304, headers); return res.end(); }
      let body = e.body;
      if (e.compressible) {
        const accept = String(req.headers['accept-encoding'] ?? '');
        const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
        if (encoding) {
          if (!e.packed.has(encoding)) e.packed.set(encoding, (await compress({ headers: { 'accept-encoding': encoding } }, e.body, 9))?.body ?? null);
          const packed = e.packed.get(encoding);
          if (packed) { body = packed; headers['Content-Encoding'] = encoding; }
        }
      }
      res.writeHead(200, headers);
      res.end(body);
    },
  };
}
const OPEN_BEFORE_PASSWORD = new Set(['GET /api/me', 'GET /api/live', 'GET /api/time', 'GET /api/prefs', 'POST /api/password/change', 'POST /api/logout', 'POST /api/marks', 'POST /api/marks/confirm',
  'POST /api/login/password', 'POST /api/login/regcode', 'POST /api/login/code/request', 'POST /api/login/code/verify', 'GET /api/login/options', 'POST /api/passkeys/login/options', 'POST /api/passkeys/login/verify', 'GET /api/session/check']);
// בקשות שבודקות "אני לא רובוט" (Cloudflare Turnstile) כשהוא מוגדר: רק כניסה ברשת. רישומי נוכחות לעולם לא.
const BOT_CHECKED = { 'POST /api/login/password': 'login', 'POST /api/login/regcode': 'login', 'POST /api/login/code/request': 'request-code' };
// סיסמה מומצאת לבדיקה כשהמשתמש לא קיים: כך זמן התשובה דומה, ואי אפשר לגלות לפי הזמן אילו שמות משתמש קיימים
const DUMMY_HASH = 'scrypt$c2FsdHNhbHRzYWx0c2FsdA==$CzFhiyP2P8R8G4x3gRJ2rSbsA3I3qSmh3xQJ4sN5DPk=';
const CODE_TTL_MS = 30 * 60_000;      // round 15: a sign-in code lasts 30 minutes (as the WhatsApp template says); still 5 tries
const CODE_MAX_ATTEMPTS = 5;
// round 15, the sign-in policy: a person signed in with a one-time code, a passkey or the registrar code on the site is signed out
// after an hour without activity (the browser after 60 minutes, the server after 65, to cover the gap between two pings), and the
// cookie ends when the browser closes. A registrar's session on a managed tablet (tablet-code) and AI connectors are not.
// The phone app (the user, 24.11): a session its app vouched for in a signed report (sessions.phone_device_id) goes by the phone's
// setting instead (phone_idle, +5 minutes in the server; 0 = no end by idle time): src/tablet-signin.mjs, bindPhoneSession.
const IDLE_METHODS = new Set(['code', 'passkey', 'regcode', 'password']);
const IDLE_SERVER_MS = SITE_IDLE_SERVER_MS;
const PHONE_IDLE_GRACE_MS = 5 * 60_000;

/**
 * @param {{ db: import('./db.mjs').Db, demo?: boolean, sendCode?: (user: any, channel: 'email'|'sms', code: string) => Promise<void>,
 *           origin?: string, now?: () => Date, cipher: { encrypt: Function, decrypt: Function } }} options
 */
export function createApp({ db, demo = false, sendCode, origin, now = () => new Date(), cipher, transports, mail, sms, ai, sync, israelSms, whatsapp, loginWhatsApp = false, jobs = false, liveSheetApi, trackingSheetApi, turnstile = createTurnstile(), botCalendar = null,
  admissionCode = null, admissionsHost = null, altchaInDemo = false, playIntegrity = null, whatsappCode = null, throttleCapacity = undefined }) {
  const cookieName = demo ? 'rishum' : '__Host-rishum';
  const allowedOrigins = new Set(String(origin ?? '').split(',').map(x => x.trim()).filter(Boolean));
  // throttleCapacity (tests only, as altchaInDemo): how many keys the sign-in throttle and the mesh's keep before they clear
  // (default THROTTLE_CAPACITY, 20,000), so a test of a flood goes past it with fewer requests (test/mesh-relay.test.mjs)
  const throttle = createThrottle({ capacity: throttleCapacity });
  const meshThrottle = meshLimits(throttleCapacity);
  const guard = authGuard({ db, throttle });
  // round 22 (src/wa-codes.mjs): "קודי אימות גם בוואטסאפ". It counts only when WhatsApp can send the code: the server's approved
  // authentication template (loginWhatsApp), or the demo (nothing really goes out). whatsappCode(phone, code): the portal's code.
  const waReady = () => demo || !!loginWhatsApp;
  const waCodesOn = async () => waReady() && await waCodesSaved(db);
  whatsappCode ??= demo ? async () => ({ demo: true }) : null;
  // an SMS to an Israeli number needs the Israeli provider; the demo has every channel
  const israelSmsOn = demo || !!israelSms || !!transports?.smsIsrael;
  const smsMayGo = phone => !String(phone ?? '').startsWith('+972') || israelSmsOn;
  const clearCookie = `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${demo ? '' : '; Secure'}`;
  /** האם לבדוק "אני לא רובוט": רק כשהמפתחות מוגדרים והאדמין לא כיבה את הבדיקה */
  const botCheckOn = async () => turnstile.configured && !(await disabledFeatures(db)).includes('bot_check');
  // round 15, the user's sign-in policy: the code request and the registrar code on the site are checked by our own invisible
  // proof of work (src/altcha.mjs), not by Cloudflare. Same switch ("bot_check"). The password (demo only) keeps Turnstile.
  // altchaInDemo (tests only): the check also in the demo, easy and without the 2 seconds
  const altcha = createAltcha({ now: () => now().getTime(), ...(altchaInDemo ? { maxNumber: 50, minFormMs: 0 } : {}) });
  const ALTCHA_ROUTES = new Set(['POST /api/login/code/request', 'POST /api/login/regcode']);
  const altchaOn = async () => (!demo || altchaInDemo) && !(await disabledFeatures(db)).includes('bot_check');
  async function botCheck(key, body, ip) {
    // round 22: in production the password is only the Google Play reviewer account's ("Reviewer sign-in"): the same ALTCHA, not Cloudflare
    if (ALTCHA_ROUTES.has(key) || (!demo && key === 'POST /api/login/password')) {
      if (!(await altchaOn())) return;
      const v = altcha.verify(body.botToken);
      if (v.ok) return;
      const code = errorCode(403);
      if (throttle.firstBlock(`bot:${ip}`, 60)) audit(db, { action: 'auth.bot_failed', entity: 'auth', entityId: 'altcha', after: { kind: 'altcha', route: key, reason: v.reason, ip, ident: maskIdent(body.username ?? body.email ?? body.phone ?? ''), code } }).catch(() => {});
      throw Object.assign(new Error(v.reason === 'too-fast' || v.reason === 'missing' ? 'רק רגע… נסו שוב בעוד כמה שניות.' : 'לא הצלחנו לאמת את הדפדפן. רעננו את הדף ונסו שוב.'), { status: 403, code, botCheck: true });
    }
    if (!BOT_CHECKED[key] || !(await botCheckOn())) return;
    const r = await turnstile.verify(body.botToken, { ip, action: BOT_CHECKED[key] });
    if (r.outage) recordFault(db, { kind: 'login', severity: 'warn', summary: 'בדיקת "אני לא רובוט" של Cloudflare לא הייתה זמינה. הכניסה הותרה בלעדיה (מגבלות הקצב עדיין חלות).', details: { route: key } }).catch(() => {});
    if (!r.ok) {
      // נרשם ביומן הכניסות עם קוד שגיאה, פעם אחת לדקה לכל כתובת (בזמן מתקפה של בוט: לא על כל בקשה)
      const code = errorCode(403);
      if (throttle.firstBlock(`bot:${ip}`, 60)) {
        audit(db, { action: 'auth.bot_failed', entity: 'auth', entityId: 'bot-check', after: { kind: 'bot-check', route: key, reason: r.reason, ip, ident: maskIdent(body.username ?? body.email ?? body.phone ?? ''), code } }).catch(() => {});
      }
      throw Object.assign(new Error(r.reason === 'missing' ? 'בדיקת האבטחה (אני לא רובוט) עוד לא הסתיימה. חכה רגע ונסה שוב.' : 'בדיקת האבטחה (אני לא רובוט) נכשלה. רענן את הדף ונסה שוב.'),
        { status: 403, code, botCheck: true });
    }
  }
  let onIncomingSms = null;          // set by the bot module: called for every incoming SMS that Evant pushes
  let onIncomingWa = null;           // set by the bot module: called for every new incoming WhatsApp message

  const files = staticStore(!demo);
  const cache = cacheFor(db);
  // the server is stopping (SIGTERM, server.stopClaiming): no new scheduled message or bulk recipient is taken; the next server goes on
  const shutdown = { stopping: false };
  // an Evant contact by US phone (opted out / blocked): a scheduled SMS checks it just before it goes (task 4.13)
  const smsContact = sms?.findContact ? phone => sms.findContact(phone) : null;

  // המשתמש של הבקשה. נשמר לכמה שניות, כדי שמסך שטוען כמה דברים במקביל לא יבדוק את החיבור חמש פעמים.
  // כל פעולת כתיבה (כולל יציאה, ביטול מכשיר או שינוי הרשאות) מרוקנת את השמירה מיד.
  const principals = new Map();
  async function principalFor(req) {
    const key = cookies(req)[cookieName];
    if (!key) return null;
    const hit = principals.get(key);
    if (hit && !db.memory && Date.now() - hit.at < 8000) return hit.value;
    const session = await sessionByKey(db, key);
    // חיבור שנותק מרחוק: המכשיר פנה לשרת עכשיו, וזה הרגע שבו הוא יוצא מהחשבון (רישומים שנחתמו בו עד עכשיו נשארים תקפים)
    if (!session) {
      const ended = await endRevokedSession(db, key).catch(() => null);
      if (ended) audit(db, { userId: ended.user_id, deviceId: ended.device_id, action: 'auth.session_ended_remote', entity: 'session', entityId: ended.id, after: { by: ended.revoked_by } }).catch(() => {});
    } else if (!demo && IDLE_METHODS.has(session.method) && await idleEnded(session)) {
      // an hour and more without activity (a phone's session: its own time): the session ends here (the page signed out already)
      await endSession(db, session.id).catch(() => {});
      principals.delete(key);
      return null;
    } else if (!session.last_seen_at || Date.now() - new Date(session.last_seen_at).getTime() > 60_000) {
      db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [session.id]).catch(() => {});
    }
    const principal = session ? await loadPrincipal(db, session.user_id) : null;
    const value = principal && { ...principal, session };
    if (principals.size > 500) principals.clear();
    principals.set(key, { at: Date.now(), value });
    return value;
  }

  /**
   * Past its idle time: the site's 65 minutes, or for a session the phone's app vouched for (while that device is a phone and not
   * revoked) the phone's setting and 5 minutes more (0: never by idle time). Nothing is looked up for a phone's session before 5
   * minutes without activity (no setting is shorter than that with its grace).
   */
  async function idleEnded(session) {
    if (!session.last_seen_at) return false;
    const idle = Date.now() - new Date(session.last_seen_at).getTime();
    if (session.phone_device_id) {
      if (idle <= PHONE_IDLE_GRACE_MS) return false;
      const minutes = await boundPhoneIdle(db, session);
      if (minutes != null) return minutes > 0 && idle > minutes * 60_000 + PHONE_IDLE_GRACE_MS;
    }
    return idle > IDLE_SERVER_MS;
  }

  // משתמש לפי מייל או טלפון. לכל משתמש יכולים להיות כמה כתובות וכמה מספרים, וכל אחד מהם מזהה אותו.
  const findUser = async (email, phone) => (email || phone ? (await db.query(`SELECT * FROM users WHERE is_active AND deleted_at IS NULL AND
    (($1::text <> '' AND (email = $1 OR $1 = ANY(extra_emails))) OR ($2::text IS NOT NULL AND (phone = $2 OR $2 = ANY(extra_phones)))) LIMIT 1`, [email ?? '', phone ?? null])).rows[0] : undefined);

  const botFaultSeen = new Map();          // כמה דיווחי Cloudflare הגיעו מכל כתובת (נגד הצפה)
  // round 16: the live channel (src/live.mjs): heartbeats for the real connection state, and pushed changes
  const liveChannel = createLive({ now });

  /** round 16: the personal code of the signed-in user, for "החשבון שלי" and for the prompt to choose one */
  async function personalCodeState(me) {
    if (me.reviewer) return { set: false, allowed: false, all: false, prompt: false };   // round 22: never on the tablets (src/play-reviewer.mjs)
    const row = (await db.query('SELECT tablet_pin IS NOT NULL AS set, personal_code_allowed AS allowed, personal_code_prompt_after AS after FROM users WHERE id = $1', [me.id])).rows[0];
    if (!row) return null;
    const all = await allCodes(db);
    return { set: row.set, allowed: all ? row.allowed : me.role === 'registrar', all,
      prompt: all && row.allowed && !row.set && (!row.after || new Date(row.after) <= now()) };
  }

  const routes = {
    'GET /api/time': async () => ({ serverTime: now().toISOString() }),
    // בדיקת בריאות לניטור מבחוץ: השרת עונה והמסד זמין. בלי שום נתון.
    'GET /api/health': async () => { await db.query('SELECT 1'); return { ok: true, serverTime: now().toISOString() }; },
    // דיווח מהדפדפן: בדיקת Cloudflare לא נטענה או נכשלה במסך הכניסה. נרשם ברשימת התקלות (עד 20 דיווחים לכתובת ב־10 דקות), בלי פרטים אישיים.
    'POST /api/login/bot-fault': async ({ body, ip }) => {
      const REASONS = { 'script-error': 'הקובץ של Cloudflare לא נטען', 'script-timeout': 'הקובץ של Cloudflare לא נטען תוך 10 שניות', 'widget-error': 'הבדיקה של Cloudflare החזירה שגיאה',
        'challenge-timeout': 'הבדיקה של Cloudflare לא הושלמה בזמן', 'token-wait': 'הכניסה חיכתה לבדיקה של Cloudflare יותר מ־15 שניות' };
      const reason = Object.hasOwn(REASONS, body?.reason) ? body.reason : null;
      if (!reason) return { ok: false };
      const key = String(ip ?? 'unknown');
      const t = Date.now();
      const list = (botFaultSeen.get(key) ?? []).filter(x => t - x < 10 * 60_000);
      if (list.length >= 20) return { ok: true, dropped: true };
      list.push(t); botFaultSeen.set(key, list);
      if (botFaultSeen.size > 5000) botFaultSeen.clear();
      const code = body?.code == null ? null : String(body.code).replace(/[^\w.-]/g, '').slice(0, 24);
      await recordFault(db, { kind: 'login', severity: 'warn', summary: `בדיקת "אני לא רובוט" של Cloudflare נכשלה במכשיר: ${REASONS[reason]}${code ? ` (קוד ${code})` : ''}.`,
        details: { reason, code, path: String(body?.path ?? '').slice(0, 60), online: body?.online !== false } }).catch(() => {});
      return { ok: true };
    },
    // אילו דרכי כניסה זמינות (למסך הכניסה, לפני שמישהו מחובר)
    'GET /api/login/options': async () => {
      const off = await disabledFeatures(db);
      // round 15: no password in production; round 16: no personal-code sign-in on the site (regcode stays false for older pages)
      // round 22: whatsapp = the switch "קודי אימות גם בוואטסאפ" is on (and can send): a phone gets SMS and WhatsApp together
      return { whatsapp: await waCodesOn(), passkeys: !off.includes('passkeys'), botSiteKey: demo && (await botCheckOn()) ? turnstile.siteKey : null, altcha: await altchaOn(), password: demo,
        regcode: false,
        // round 22: "Reviewer sign-in" (a username and a password) while the admin keeps the Google Play reviewer account on
        reviewer: await reviewerOn(db) };
    },

    // round 15: a fresh challenge for the invisible check (no cookie, never cached)
    'GET /api/altcha/challenge': async ({ res }) => { res?.setHeader?.('Cache-Control', 'no-store'); return altcha.challenge(); },
    'POST /api/login/code/request': async ({ body, ip }) => {
      // a phone code (channel sms; whatsapp from an older page) or a code by e-mail. Round 22: with "קודי אימות גם בוואטסאפ" on, a
      // phone gets the code by SMS and by WhatsApp together (a number SMS does not reach: WhatsApp only), with no choice; off: SMS.
      // via: the channels for the number that was typed. It never depends on whether the number is registered.
      const wa = await waCodesOn();
      const phoneCode = body.channel === 'sms' || body.channel === 'whatsapp';
      const typed = phoneCode ? intlPhone(body.phone) : null;
      const channelsFor = phone => (!wa || !phone ? ['sms'] : codeChannels(phone, { sms: smsMayGo(phone) }));
      const via = typed ? channelsFor(typed) : undefined;
      // round 15: the trap field (hidden off screen; a person never fills it): the usual answer, nothing is sent, written in the log
      if (String(body.hp_x7 ?? '').trim()) { audit(db, { action: 'auth.bot_failed', entity: 'auth', entityId: 'honeypot', after: { kind: 'honeypot', ip } }).catch(() => {}); return { sent: true, via }; }
      const email = normEmail(body.email);
      // the limit is per address or number (not one shared counter for every SMS request)
      const ident = email || intlPhone(body.phone) || ip;
      await guard.rate('code-send', `codeip:${ip}`, RATES.codeSendIp, { ip, ident });
      // round 15: per address or number: once a minute, 5 an hour, 10 a day (the policy); the IP gets only a very high ceiling
      await guard.rate('code-send', `codemin:${ident}`, RATES.codeSendMinute, { ip, ident });
      await guard.rate('code-send', `code:${ident}`, RATES.codeSend, { ip, ident });
      await guard.rate('code-send', `codeday:${ident}`, RATES.codeSendDay, { ip, ident });
      const phone = intlPhone(body.phone);
      const user = await findUser(email, phone);
      // תמיד אותה תשובה, כדי לא לחשוף אילו כתובות רשומות
      if (!user) return { sent: true, via };
      // הקוד נשלח אל הכתובת או המספר שהמשתמש הקליד (אחד מאלה שמוגדרים לו)
      const target = { ...user, email: !phoneCode && email ? email : user.email, phone: phoneCode && phone ? phone : user.phone };
      const channels = phoneCode ? channelsFor(target.phone) : ['email'];
      const code = newCode();
      // one code for every channel; the row says SMS when an SMS is part of it
      await db.query('INSERT INTO login_codes (user_id, channel, purpose, code_hash, expires_at) VALUES ($1,$2,$3,$4,$5)',
        [user.id, channels.includes('sms') ? 'sms' : channels[0], body.purpose === 'reset' ? 'reset' : 'login', sha256(`${user.id}:${code}`), new Date(now().getTime() + CODE_TTL_MS)]);
      if (demo) return { sent: true, via, demoCode: code };
      // השליחה נעשית ברקע: התשובה חוזרת מיד, והקוד יוצא לדרך בלי שהמסך ימתין לשרת המייל או הסמס.
      // כל ערוץ לחוד (SMS ווואטסאפ): כישלון של אחד לא עוצר את השני, ונרשם ברשימת התקלות (ניהול ← יומנים ותקלות). המשתמש לא רואה שגיאה.
      sendEach(channels, ch => sendCode(target, ch, code), (ch, error) => {
        console.error('login code not sent', ch, error?.message);
        recordFault(db, { kind: 'login-code', severity: 'warn', summary: ch === 'sms' ? 'קוד כניסה ב־SMS לא נשלח' : ch === 'whatsapp' ? 'קוד כניסה בוואטסאפ לא נשלח' : 'קוד כניסה במייל לא נשלח',
          details: { channel: ch, also: channels.filter(c => c !== ch), reason: String(error?.message ?? '').slice(0, 200) }, userId: user.id }).catch(() => {});
      }).catch(() => {});
      return { sent: true, via };
    },

    'POST /api/login/code/verify': async ({ body, res, req, ip }) => {
      const email = normEmail(body.email);
      const ident = email || intlPhone(body.phone) || '';
      await guard.gate('code', [`codevip:${ip}`, `codev:${ident}`], { ip, ident });
      const user = await findUser(email, intlPhone(body.phone));
      if (!user) { await guard.failed('code', [[`codevip:${ip}`, RULES.codeIp]], { ip }); throw httpError(401, 'הקוד שגוי או שפג תוקפו'); }
      const wrong = () => httpError(401, 'הקוד שגוי או שפג תוקפו');
      const resetHash = typeof body.newPassword === 'string' && body.newPassword.length >= 8 ? await hashPassword(body.newPassword) : null;
      // כל הבדיקה וסימון הקוד כמשומש בפעולה אטומית אחת: שתי בקשות במקביל לא יקבלו שתיהן כניסה.
      const outcome = await db.tx(async q => {
        // round 15: every code still valid counts (a new code does not cancel the one before it, so a late e-mail does not confuse)
        const rows = (await q.query(`SELECT * FROM login_codes WHERE user_id = $1 AND used_at IS NULL AND expires_at > $2 AND attempts < $3
          ORDER BY id DESC LIMIT 5 FOR UPDATE`, [user.id, now(), CODE_MAX_ATTEMPTS])).rows;
        const typed = sha256(`${user.id}:${String(body.code ?? '').trim()}`);
        const row = rows.find(r => r.code_hash === typed);
        if (!row) {
          if (rows.length) await q.query('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ANY($1)', [rows.map(r => r.id)]);
          return { error: 'wrong' };
        }
        if (row.purpose === 'reset' && !user.can_change_password) return { error: 'locked' };
        if (row.purpose === 'reset' && !resetHash) return { error: 'password' };
        const used = await q.query('UPDATE login_codes SET used_at = $2 WHERE id = $1 AND used_at IS NULL AND attempts < $3 RETURNING id', [row.id, now(), CODE_MAX_ATTEMPTS]);
        if (!used.rows.length) return { error: 'wrong' };
        if (row.purpose === 'reset') {
          await q.query('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [user.id, resetHash]);
          await audit(q, { userId: user.id, action: 'user.password_reset', entity: 'user', entityId: user.id });
        }
        return { ok: true };
      });
      if (outcome.error === 'password') throw httpError(400, 'הסיסמה צריכה לכלול לפחות 8 תווים');
      if (outcome.error === 'locked') throw httpError(403, 'החלפת הסיסמה חסומה לחשבון הזה. פנה למנהל המערכת.');
      if (outcome.error) {
        await guard.failed('code', [[`codevip:${ip}`, RULES.codeIp], [`codev:${ident}`, RULES.code]], { ip, userId: user.id, reason: 'wrong-code', method: 'code' });
        throw wrong();
      }
      guard.success(`codev:${ident}`);
      return login(user, { res, req, ip }, body.deviceId, { method: 'code' });
    },

    'POST /api/login/password': async ({ body, res, req, ip }) => {
      // שם משתמש (בעברית או באנגלית), כתובת מייל או מספר טלפון של המשתמש: מה שיש בו @ הוא מייל; מה שנראה כמו מספר טלפון נבדק גם כטלפון
      const ident = String(body.username ?? body.email ?? '').trim();
      const byName = !ident.includes('@');
      const email = byName ? '' : normEmail(ident);
      const phone = byName && /^[+(\d][\d\s().-]{6,24}$/.test(ident) ? intlPhone(ident) : null;
      const acct = `pw:${(byName ? phone ?? ident.toLowerCase() : email) || ip}`;
      await guard.rate('password', `loginip:${ip}`, RATES.loginIp, { ip, ident });
      await guard.gate('password', [`pwip:${ip}`, acct], { ip, ident });
      let user = byName
        ? (ident ? (await db.query('SELECT * FROM users WHERE is_active AND deleted_at IS NULL AND lower(username) = lower($1) LIMIT 1', [ident.slice(0, 60)])).rows[0] : undefined)
        : await findUser(email, null);
      if (!user && phone) user = await findUser('', phone);
      const ok = await verifyPassword(String(body.password ?? ''), user?.password_hash ?? DUMMY_HASH);
      if (!user || !user.password_hash || !ok) {
        await guard.failed('password', [[`pwip:${ip}`, RULES.passwordIp], [acct, RULES.password]], { ip, userId: user?.id ?? null, reason: 'wrong-password', method: 'password' });
        throw httpError(401, 'שם המשתמש (או המייל או הטלפון) או הסיסמה שגויים');
      }
      guard.success(acct);
      return login(user, { res, req, ip }, body.deviceId, { method: 'password' });
    },

    // round 16 (the user): the registrar code sign-in on the site (round 11) is gone. On the site one signs in with a one-time code
    // or a passkey; the personal code works on the yeshiva's managed tablets. An old page still cached somewhere is told why.
    'POST /api/login/regcode': async () => {
      throw httpError(410, 'הכניסה בקוד אישי באתר בוטלה. נכנסים בקוד חד־פעמי (לטלפון או למייל) או במפתח גישה. בטאבלטים של הישיבה הקוד האישי ממשיך לעבוד.');
    },

    // החלפת סיסמה על ידי המשתמש עצמו. בהחלפה שהמערכת דורשת (כניסה ראשונה) לא מבקשים את הסיסמה הקודמת: המשתמש נכנס הרגע.
    'POST /api/password/change': async ({ me, body, ip }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      if (!me.mustChangePassword && !me.canChangePassword) throw httpError(403, 'החלפת הסיסמה חסומה לחשבון הזה. פנה למנהל המערכת.');
      await guard.gate('password-change', [`pwch:${me.id}`], { ip, userId: me.id });
      const row = (await db.query('SELECT password_hash FROM users WHERE id = $1', [me.id])).rows[0];
      if (!me.mustChangePassword && row.password_hash && !(await verifyPassword(String(body.current ?? ''), row.password_hash))) {
        await guard.failed('password-change', [[`pwch:${me.id}`, RULES.passwordChange]], { ip, userId: me.id, reason: 'wrong-current-password', method: 'password-change' });
        throw httpError(400, 'הסיסמה הנוכחית שגויה');
      }
      const next = String(body.next ?? '');
      if (row.password_hash && (await verifyPassword(next, row.password_hash))) throw httpError(400, 'הסיסמה החדשה זהה לקודמת. צריך לבחור סיסמה אחרת.');
      const hash = await hashPassword(next);
      await db.tx(async q => {
        await q.query('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [me.id, hash]);
        // שאר החיבורים של המשתמש (מכשירים אחרים) מתנתקים. טאבלט בלי אינטרנט יוצא כשיתחבר, ורישומיו עד אז נשארים תקפים.
        await revokeSessions(q, { userId: me.id, except: me.session.id, by: me.id });
        await audit(q, { userId: me.id, action: 'user.password_change', entity: 'user', entityId: me.id });
      });
      return { ok: true };
    },

    'POST /api/logout': async ({ me, res }) => {
      if (me) await endSession(db, me.session.id);
      res.setHeader('Set-Cookie', clearCookie);
      return { ok: true };
    },

    // round 16: the live channel. The route writes the stream itself (handled), signed in or not (then heartbeats only).
    'GET /api/live': async ({ req, res, me }) => { liveChannel.handle(req, res, me); return { handled: true }; },
    'GET /api/me': async ({ me, url }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      // המכשיר ששמור בדפדפן: אם בוטל בינתיים (או נמחק), הדפדפן מוחק את המפתח ומציע לרשום את המכשיר מחדש
      const deviceId = url.searchParams.get('device');
      let deviceState = null;
      if (deviceId) {
        const d = (await db.query('SELECT revoked_at FROM devices WHERE id = $1', [deviceId])).rows[0];
        deviceState = !d ? 'unknown' : d.revoked_at ? 'revoked' : 'ok';
      }
      // the page signs out after idleMinutes without activity: an hour, or for a session the phone's app vouched for the phone's
      // setting (24.11; 0 = null: never by idle time)
      const idleRule = !demo && IDLE_METHODS.has(me.session.method);
      const phoneIdle = idleRule ? await boundPhoneIdle(db, me.session) : null;
      return { id: me.id, name: me.name, role: me.role, sessionId: me.session.id,
        permissions: PERMISSIONS.filter(p => can(me, p)), today: localDate(now()), hebrewToday: hebrewDate(localDate(now())), build: (await files.buildInfo()).build,
        mustChangePassword: !!me.mustChangePassword, canChangePassword: !!me.canChangePassword, hasPassword: !!me.hasPassword, deviceState, featuresOff: await disabledFeatures(db),
        readOnly: me.role === 'readonly', ...(me.reviewer ? { reviewer: true } : {}), idleMinutes: !idleRule ? null : phoneIdle == null ? 60 : phoneIdle || null,
        // round 16: the personal code: set or not, allowed or not, and whether to offer choosing one now (not before the switch is on)
        personalCode: await personalCodeState(me),
        // round 16: how long the session still has (a span, not a time: the device's clock may be wrong)
        expiresInMs: me.session.expires_at ? Math.max(0, new Date(me.session.expires_at).getTime() - now().getTime()) : null };
    },
    // round 15: the browser says "there was activity" at most every 5 minutes; any signed-in request keeps the session alive
    'POST /api/session/ping': async ({ me }) => { if (!me) throw httpError(401, 'לא מחובר'); return { ok: true }; },

    'POST /api/devices/enroll': async ({ me, body }) => {
      // every user who registers attendance can enroll the device they are using, unless an admin turned that off.
      // round 22: the phone app (kind 'phone') enrolls the phone of any signed-in user, under the same switch: after the first
      // sign-in the phone is approved in the Bluetooth mesh (its app key is bound next, POST /api/devices/native-key)
      // (a new phone only while self-enrollment is on, also for a devices manager)
      const phone = body.kind === 'phone';
      const selfEnroll = !(await disabledFeatures(db)).includes('self_enroll');
      if (phone && !selfEnroll) { if (!me) throw httpError(401, 'לא מחובר'); throw httpError(403, 'רישום עצמי של מכשירים כבוי, ולכן אי אפשר לרשום טלפון חדש'); }
      if (!(me && (phone || can(me, 'attendance.mark')) && selfEnroll)) requirePermission(me, 'devices.manage');
      const jwk = body.publicKey;
      if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || jwk.d) throw httpError(400, 'מפתח לא תקין');
      const id = newId(9);
      // רישום מחדש של מכשיר קיים (למשל אחרי ניקוי הדפדפן): הרישום הישן מבוטל והשם עובר לחדש, כדי שלא יהיו שתי שורות לאותו מחשב
      const replaces = body.replaceDeviceId ? (await db.query('SELECT id, label, enrolled_by FROM devices WHERE id = $1 AND revoked_at IS NULL', [String(body.replaceDeviceId)])).rows[0] : null;
      if (body.replaceDeviceId && (!replaces || (replaces.enrolled_by !== me.id && !can(me, 'devices.manage')))) throw httpError(403, 'אי אפשר להחליף את המכשיר הזה');
      const label = String((replaces ? replaces.label : body.label) ?? (phone ? 'טלפון' : 'טאבלט')).slice(0, 60);
      // round 12: no device is approved for the registrars by itself (a manager approves it in the tablets screen, for its report
      // key). enrolled_at follows the server's clock: a mark the device signs cannot be older than the device (src/marks.mjs).
      await db.query('INSERT INTO devices (id, label, public_key, enrolled_by, enrolled_at, kind) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, label, JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }), me.id, now(), phone ? 'phone' : null]);
      if (replaces) {
        await db.query('UPDATE devices SET revoked_at = $2 WHERE id = $1', [replaces.id, now()]);
        await audit(db, { userId: me.id, action: 'device.replace', entity: 'device', entityId: replaces.id, after: { replacedBy: id } });
      }
      // החיבור הנוכחי שייך מעכשיו למכשיר הזה (רשומות חתומות דורשות חיבור שקשור למכשיר החותם)
      await db.query('UPDATE sessions SET device_id = $2 WHERE id = $1', [me.session.id, id]);
      await audit(db, { userId: me.id, deviceId: id, action: 'device.enroll', entity: 'device', entityId: id, after: { label } });
      return { deviceId: id, label };
    },

    // מכשירים פעילים שהמשתמש רשם (או כולם, למנהל מכשירים): לבחירה ב"רישום מחדש של מכשיר קיים"
    'GET /api/devices/mine': async ({ me }) => {
      if (!me || !can(me, 'attendance.mark')) throw httpError(403, 'אין הרשאה');
      const rows = (await db.query('SELECT id, label, enrolled_at FROM devices WHERE revoked_at IS NULL AND (enrolled_by = $1 OR $2) ORDER BY enrolled_at DESC LIMIT 50', [me.id, can(me, 'devices.manage')])).rows;
      return { devices: rows.map(d => ({ id: d.id, label: d.label, enrolledAt: d.enrolled_at })) };
    },

    // round 15: a tablet's name (shown at the bottom of its "who registers now?" screen; it reaches the tablet in its next report)
    'POST /api/devices/rename': async ({ me, body }) => {
      requirePermission(me, 'devices.manage');
      const label = String(body.label ?? '').replace(/[\u0591-\u05C7]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!label) throw httpError(400, 'צריך שם לטאבלט');
      const r = await db.query('UPDATE devices SET label = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id', [String(body.deviceId ?? ''), label]);
      if (!r.rows.length) throw httpError(404, 'הטאבלט לא נמצא');
      await audit(db, { userId: me.id, deviceId: r.rows[0].id, action: 'device.rename', entity: 'device', entityId: r.rows[0].id, after: { label } });
      return { ok: true, label };
    },
    'POST /api/devices/revoke': async ({ me, body }) => {
      requirePermission(me, 'devices.manage');
      await db.query('UPDATE devices SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL', [String(body.deviceId), now()]);
      await audit(db, { userId: me.id, action: 'device.revoke', entity: 'device', entityId: String(body.deviceId) });
      return { ok: true };
    },

    'GET /api/roster': async ({ me }) => {
      requirePermission(me, 'attendance.mark');
      const today = localDate(now());
      return { ...(await rosterFor(db, me, today)), ...(await declarationsForRoster(db, today, me)) };
    },

    // יום אחר במסך הרישום (אדמין, מנהל, משגיח: תיקון לאחור בלי הגבלת זמן): הסדרים, הרישומים והאישורים של אותו יום
    'GET /api/roster/day': async ({ me, url }) => {
      requirePermission(me, 'attendance.mark');
      requirePermission(me, 'attendance.fix_past');
      const date = String(url.searchParams.get('date') ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpError(400, 'תאריך לא תקין');
      if (date > localDate(now())) throw httpError(400, 'אפשר לרשום נוכחות רק עד היום. לימים הבאים: אישור מראש.');
      const r = await rosterFor(db, me, date, { from: date, to: date, marksFrom: date, marksTo: date });
      return { date, slots: r.slots, marks: r.marks, approvals: r.approvals, students: r.students };
    },

    'POST /api/approvals': async ({ me, body }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      return createApproval(db, me, body, cipher);
    },
    'POST /api/approvals/cancel': async ({ me, body }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      return cancelApproval(db, me, body.id);
    },
    'POST /api/approvals/update': async ({ me, body }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      return updateApproval(db, me, body, cipher);
    },
    'POST /api/approvals/restore': async ({ me, body }) => {
      if (!me) throw httpError(401, 'לא מחובר');
      return restoreApproval(db, me, body.id);
    },

    // בלי עוגיה: הרשומות מאומתות לפי חתימת המכשיר, כדי שיתקבלו גם אחרי יציאה מהחשבון.
    // רישומים מזויפים (מכשיר לא מוכר, חתימה שגויה) נרשמים ביומן ובתקלות; כתובת ששולחת הרבה כאלה נעצרת זמנית, כדי שלא תציף את המסד.
    // רישום אמיתי מטאבלט רשום (גם אחרי ימים בלי אינטרנט) לא נספר כאן ולא נבדק ב־Turnstile.
    'POST /api/marks': async ({ body, ip }) => {
      await guard.gate('marks', [`marksip:${ip}`], { ip });
      const results = await ingestEvents(db, body.events, now());
      const forged = results.filter(r => ['unknown-device', 'bad-signature', 'malformed', 'session-not-bound-to-device'].includes(r.reason)).length;
      for (let i = 0; i < forged; i++) throttle.fail(`marksip:${ip}`, RULES.marks);
      return { serverTime: now().toISOString(), results };
    },
    'POST /api/marks/confirm': async ({ body }) => ({ stored: await confirmStored(db, body.ids) }),
  };

  const tx = transports ?? demoTransports();
  // בהדגמה ובבדיקות: תיבת מייל ועוזר AI מדומים, כדי שכל המסכים יעבדו בלי חשבונות אמיתיים
  if (demo) { mail ??= lazyDemoMail(db); ai ??= createDemoAi(); whatsapp ??= demoWhatsApp(); }
  const wa = whatsappModule({ db, wa: whatsapp, cipher, demo, onIncoming: m => onIncomingWa?.(m) });
  const waCfg = waSetup({ db, cipher, module: wa, env: !!whatsapp });
  if (!whatsapp) waCfg.load().catch(error => console.error('whatsapp settings', error.message));
  // round 11: two channels (staff, students); evant = the connector, also read-only for 'open access to an Evant group' (a fake group in the demo)
  const bot = smsBot({ db, cipher, ai, transports: tx, now, routes, whatsapp: () => wa.client(), mail, evant: sms?.groupMembers ? sms : demo ? demoEvantGroups(db) : null, calendar: botCalendar });
  // round 11 (bot-selfreg): Evant's "Join Organization" webhook on the same address → self-registration in a watched group (src/evant-selfreg.mjs)
  const evantIn = evantHook({ db, cipher, sms: sms ?? null, onIncoming: row => onIncomingSms?.(row), onJoin: p => bot.selfreg.onJoin(p) });
  // רשימת נוכחות בהודעה (src/attendance-text.mjs): איש צוות עם ההרשאה ששולח רשימת שמות מטופל כאן קודם; כל הודעה אחרת עוברת לבוט כמו קודם
  const attText = attendanceText({ db, cipher, transports: tx, whatsapp: () => wa.client(), now, demo,
    simulate: demo ? {
      sms: ({ phone, text }) => evantIn.store({ inboxId: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)), userId: 0, phone, name: null, text, at: now() }),
      whatsapp: ({ phone, text }) => { if (!wa.client()) throw httpError(503, 'וואטסאפ לא מחובר'); return wa.store([{ waId: `sim-${newId(12)}`, phone, kind: 'text', text, at: now(), profile: null }], []); },
    } : null });
  onIncomingSms = row => {
    admissions.incoming('sms', row);              // round 12: a message from an applicant also enters his admission thread
    attText.inbound({ channel: 'sms', phone: row.phone, text: row.text, smsRowId: row.id })
      .then(done => (done ? null : bot.onIncoming(row))).catch(error => console.error('bot', error.message));
  };
  onIncomingWa = m => {
    admissions.incoming('whatsapp', m);
    (m?.kind === 'text' ? attText.inbound({ channel: 'whatsapp', phone: m.phone, text: m.text }) : Promise.resolve(false))
      .then(done => (done ? null : bot.onWhatsApp(m))).catch(error => console.error('bot whatsapp', error.message));
  };
  const integrations = async () => ({
    sms: { configured: demo || !!transports?.sms, inbox: demo || !!sms, demo, israel: !!israelSms, israelSender: israelSms?.sender ?? null, israelViaProxy: !!israelSms?.viaProxy, israelHost: israelSms?.host ?? null },
    mail: mail ? await mail.accounts().catch(() => []) : [],
    ai: { configured: !!ai?.configured, demo: !!ai?.demo },
    whatsapp: { configured: !!wa.client(), demo: !!wa.client()?.demo, login: await waCodesOn() },
  });
  // round 22: the portal's sign-in code from here (POST /api/v1/portal/code): WhatsApp, and SMS to an Israeli number through the same
  // Israeli SMS as the admission form, under its daily cap (admissions is set up below; it is only read when a request comes)
  const portalCodes = { active: waCodesOn, whatsapp: whatsappCode,
    sms: { on: () => israelSmsOn, capReached: () => admissions.smsCapReached(), send: (phone, text) => tx.sms(phone, text) } };
  // round 12: the parents' portal (profile edits, messages, notifications; round 22: no approval requests); its API is part of /api/v1 below
  const portal = portalModule({ db, cipher, transports: tx, whatsapp: () => wa.client(), mail, routes, now, calendar: botCalendar });
  Object.assign(routes, portal.routes);
  Object.assign(routes, staffRoutes({ db, cipher, now }), dashboardRoutes({ db, now }), messageRoutes({ db, transports: tx, whatsapp: () => wa.client(), shutdown, smsContact }),
    peopleRoutes({ db, cipher }), logRoutes({ db, status: integrations, routes }), documentRoutes({ db, cipher }), mailRoutes({ db, mail, demo, transports: tx }),
    smsRoutes({ db, sms, transports: tx, demo, israelSms }), smartRoutes({ db, cipher }), aiRoutes({ db, cipher, ai, mail, now, routes, whatsapp: () => !!wa.client() }),
    syncRoutes({ db, sync }), integrationRoutes({ db, now, portal: portal.parts, codes: portalCodes }), wa.routes, declarationRoutes({ db, now }), evantIn.routes, waCfg.routes, sheetsRoutes({ db, demo }), featureRoutes({ db }), bot.routes);
  // round 15: a student's phone changed on the card, or by an approved edit from the parents' portal: the Evant contact follows by
  // itself (created with the yeshiva's name format and added to the mapped groups; an existing one gets its groups), through the
  // same checked job as the bot's phone updates (src/evant-sync.mjs, phase 'evant'). Anything doubtful is left and written to the faults log.
  for (const [route, idOf] of [['POST /api/student/save', b => b?.id], ['POST /api/portal/edits/decide', null]]) {
    const inner = routes[route];
    if (!inner) continue;
    routes[route] = async ctx => {
      const sid = idOf ? String(idOf(ctx.body) ?? '') : String((await db.query('SELECT student_id FROM portal_edits WHERE id = $1', [Number(ctx.body?.id) || 0]).catch(() => ({ rows: [] }))).rows[0]?.student_id ?? '');
      const before = sid ? (await db.query('SELECT phone FROM students WHERE id = $1', [sid])).rows[0]?.phone ?? null : null;
      const result = await inner(ctx);
      if (sid && routes['POST /api/student/phones']) {
        const after = (await db.query('SELECT phone FROM students WHERE id = $1', [sid])).rows[0]?.phone ?? null;
        if (after && after !== before) {
          routes['POST /api/student/phones']({ ...ctx, ip: 'auto', body: { key: crypto.randomUUID(), phase: 'evant', items: [{ studentId: sid, phone: after }] } })
            .catch(error => recordFault(db, { kind: 'evant', severity: 'warn', summary: 'איש הקשר באיבנט לא עודכן אחרי שינוי הטלפון בכרטיס.', details: { studentId: sid, reason: String(error.message).slice(0, 240) }, userId: ctx.me?.id ?? null }).catch(() => {}));
        }
      }
      return result;
    };
  }
  // תלמיד חדש, עדכון ומחיקה של כמה תלמידים, סל המחזור, המספר המזהה, וייבוא מקובץ או מגיליון
  Object.assign(routes, studentRecordRoutes({ db, routes }), binRoutes({ db }), importRoutes({ db, demo }));

  // the live Google sheet (two-way: edits in its daily tab come back here); runs in the background only in the real server
  const live = liveSheet({ db, cipher, routes, demo: demo && !liveSheetApi, ...(liveSheetApi ? liveSheetApi : {}) });
  Object.assign(routes, live.routes);
  const backup = backupJob({ db });
  Object.assign(routes, backup.routes);
  // round 13: a bounce because the recipient's mailbox is full marks the address unreliable (no more mail to it)
  const bounces = mailBounces({ db, service: () => mail ?? null });
  Object.assign(routes, bounces.routes);
  Object.assign(routes, filterRoutes({ db }), groupSettingsRoutes({ db }));
  Object.assign(routes, sederRulesRoutes({ db, now }));   // round 23: the seder time rules (ניהול ← סדרים ולוח שנה), the assistant and MCP
  Object.assign(routes, eventRoutes({ db, now }));
  Object.assign(routes, androidRoutes({ db, now, cipher, playIntegrity }));      // the Android app: kiosk release flag, app reports, the install file (round 22: Play Integrity for phones)
  Object.assign(routes, meshRoutes({ db, now, cipher, limits: meshThrottle }));   // round 22: the Bluetooth mesh (marks other devices carried, signed receipts); its own limits
  Object.assign(routes, tabletSigninRoutes({ db, now, cookieName }));   // round 11: registrar codes for the tablets, and the sign-in policy
  Object.assign(routes, waCodesRoutes({ db, ready: waReady }));      // round 22: "קודי אימות גם בוואטסאפ" (settings.manage)
  Object.assign(routes, extrasRoutes({ db, ai, now }));          // round 10: free-text filter, approval templates and drafts from messages, bulk marks, note delete
  Object.assign(routes, chavrutaRoutes({ db }), attText.routes);       // round 10: chavrutas, attendance lists by SMS / WhatsApp
  Object.assign(routes, studyRoutes({ db }));                           // round 11: study material per seder
  const personal = personalModule({ db, transports: tx, whatsapp: () => wa.client(), mail, ai, cipher, routes, now });   // reminders, tasks, alerts, saved views
  Object.assign(routes, personal.routes);
  Object.assign(routes, gradeRoutes({ db }));
  const aiHistory = aiHistoryModule({ db, cipher, now });
  Object.assign(routes, aiHistory.routes);
  const tracking = trackingModule({ db, reminders: personal.reminders, now, demo, routes, ...(trackingSheetApi ?? {}) });   // tracking lists: alerts and Google sheets
  Object.assign(routes, tracking.routes);
  // round 12: new-students admission. The public site (talmidim.school.example) is answered only by admissions.handle, by host name.
  const admissions = admissionsModule({ db, cipher, transports: tx, whatsapp: () => wa.client(), mail, sms, ai, now, demo, routes, turnstile, throttle, guard,
    reminders: personal.reminders, afterWrite: () => { principals.clear(); cache.noteWrite(); }, sendCode: admissionCode, publicHostName: admissionsHost,
    altcha, altchaOn, waCodes: waCodesOn });   // round 21: the public site's bot check is the same ALTCHA as the sign-in here; round 22: the WhatsApp codes switch
  Object.assign(routes, admissions.routes);
  // task 4.13 (stage 1): scheduled sends, the one queue for every channel and every place a message is sent (src/send-queue.mjs).
  // The send routes take sendAt (checked in full, kept, sent at its time through the same route); the list, edit, cancel, send now
  // and duplicate routes; a problem is told in the bell (personal.reminders.notice). After every send route above is in place.
  const queue = sendQueue({ db, cipher, routes, now, calendar: botCalendar, notice: (...a) => personal.reminders.notice(...a), evantSection: me => bot.messaging.evantSection(me), shutdown, smsContact,
    // what the bot scheduled waits while the bot's switch "תזמון הודעות אישיות" is off (as before); it goes when it is on again, unless late by then
    holdFor: async row => (row.source === 'bot' && !(await bot.messaging.settings()).schedulePersonal?.enabled ? 'תזמון הודעות אישיות כבוי בהגדרות הבוט' : null) });
  routes[SEND_QUEUE] = queue;
  Object.assign(routes, queue.routes);
  queue.wrapSendRoutes();
  if (jobs) {
    live.start(); backup.start(); bounces.start(); bot.start(); personal.start(); aiHistory.start(); tracking.start(); portal.start(); admissions.start();
    queue.start();                                     // every 15 seconds, on the connections that are open already
    // a bulk message a restart cut in the middle goes on from the next recipient (the plan's question 9), once the old server is gone
    setTimeout(() => messageRoutes.resumeInterrupted?.().catch(error => console.error('resume sends', error.message)), 60_000).unref();
    setInterval(() => messageRoutes.retryWaiting?.().catch(error => console.error('wa waiting', error.message)), 5 * 60_000).unref();
    // round 16: the delivery state of SMS messages Evant took (each one asked about only while it is in the queue)
    setInterval(() => messageRoutes.watchDelivery?.().catch(error => console.error('sms delivery', error.message)), 5_000).unref();
    // תבניות וואטסאפ: המצב מתעדכן מ־Meta לבד (כל 30 שניות כשיש תבנית שממתינה לאישור, אחרת כל 15 דקות), ותבנית שלא הגיעה ל־Meta נשלחת שוב
    waCfg.startPolling();
  }

  // חיבור MCP (Claude, ChatGPT): הפעולות שלו עוברות דרך אותם נתיבים ואותן בדיקות הרשאה כמו המסכים
  const mcp = createMcp({ db, routes, now, demo, afterWrite: () => { principals.clear(); cache.noteWrite(); }, throttle, guard });
  Object.assign(routes, mcp.routes);

  /** כניסה מוצלחת (סיסמה, קוד או מפתח גישה): חיבור חדש, קשור לטאבלט אם הכניסה ממנו, ורשומה ביומן הכניסות עם הדרך */
  async function login(user, { res, req, ip }, deviceId, { method, passkeyId = null, passkeyName = null, hours = null } = {}) {
    if (!user.is_active || user.deleted_at) throw httpError(401, 'החשבון הזה לא פעיל. פנה למנהל המערכת.');
    await checkSigninMethod(db, user, method, { production: !demo });      // the sign-in policy of the user's role; no password in production (src/tablet-signin.mjs)
    const device = deviceId ? (await db.query('SELECT id FROM devices WHERE id = $1 AND revoked_at IS NULL', [String(deviceId)])).rows[0] : null;
    const session = await createSession(db, user.id, device?.id ?? null, { userAgent: req?.headers?.['user-agent'], ip, method, passkeyId });
    // a short sign-in (the registrar code on a device that may be someone else's): the session and the cookie end sooner
    if (hours) await db.query('UPDATE sessions SET expires_at = $2 WHERE id = $1', [session.id, new Date(Date.now() + hours * 3_600_000)]);   // as createSession: the database checks it against its own clock
    // round 15: in production a person's cookie ends with the browser (no Max-Age); the demo and the tests keep 30 days
    const sessionOnly = !demo && IDLE_METHODS.has(method);
    res.setHeader('Set-Cookie', `${cookieName}=${session.key}; Path=/;${sessionOnly ? '' : ` Max-Age=${hours ? hours * 3600 : 30 * 86400};`} HttpOnly; SameSite=Strict${demo ? '' : '; Secure'}`);
    await audit(db, { userId: user.id, deviceId: device?.id ?? null, action: 'user.login', entity: 'session', entityId: session.id, after: { method, ip, ...(passkeyName ? { passkey: passkeyName } : {}) } });
    return { ok: true, sessionId: session.id, mustChangePassword: !!user.must_change_password };
  }
  Object.assign(routes, accountSecurity({ db, now, allowedOrigins, guard, login }).routes);
  Object.assign(routes, playReviewerRoutes({ db, now }));      // round 22: the Google Play reviewer account, for the admin (users screen)
  // "קריאה בלבד": כל נתיבי הכתיבה עטופים בבדיקה אחת (גם מהעוזר ומחיבורי MCP, שקוראים לאותם נתיבים)
  guardReadOnly(routes, db);
  // round 22: the Google Play reviewer account: every route that writes, and every AI / MCP route, refused before it runs
  guardReviewer(routes, db);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    setSecurityHeaders(res, url.pathname === '/portal-maintenance.html');
    // בייצור: כל בקשה שהגיעה בלי הצפנה מופנית ל־HTTPS (השרת יושב מאחורי הנתב של Heroku)
    if (!demo && req.headers['x-forwarded-proto'] === 'http') {
      res.writeHead(308, { Location: `https://${req.headers.host}${req.url}` });
      return res.end();
    }
    // דף התחזוקה של האזור האישי נטען בתוך מסגרת של Heroku מהכתובת הזו עצמה. מעבר ל-rishum.school.example מכניס את Cloudflare באמצע,
    // ובדיקת Cloudflare לא נפתחת בתוך מסגרת, כך שההורים ראו "לא ניתן היה להתחבר". לכן הדף והקבצים שלו לא עוברים.
    // מסך שנפתח בכתובת הישנה של Heroku עובר לכתובת הקבועה (rishum.school.example). מכשיר שנרשם בכתובת אחרת שמור בדפדפן לכל כתובת בנפרד,
    // ולכן פתיחה בשתי כתובות שונות נראית כמו מכשיר שלא נרשם. רק דפים (GET), לא API ולא webhooks.
    const canonical = process.env.CANONICAL_HOST;
    // round 12: the public admission site has its own host name. It is never redirected to the staff host, and nothing of the staff answers on it.
    const publicSite = admissions.isPublicHost(req);
    if (!demo && !publicSite && canonical && req.method === 'GET' && req.headers.host !== canonical && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/mcp') && !MAINTENANCE_FILES.has(url.pathname)) {
      res.writeHead(301, { Location: `https://${canonical}${req.url}` });
      return res.end();
    }
    const started = performance.now();
    let me = null;
    try {
      if (publicSite) return await admissions.handle(req, res, url);
      if (await mcp.handle(req, res, url)) return;
      if (await wa.handle(req, res, url)) return;
      if (await evantIn.handle(req, res, url)) return;
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return await files.send(req, res, 'index.html');
      if (req.method === 'GET' && STATIC.has(url.pathname)) return await files.send(req, res, url.pathname.slice(1));
      // כל כתובת של מסך (למשל /students או /student/s001/attendance) מחזירה את האפליקציה, והניתוב נעשה בדפדפן
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && !/\.[a-z0-9]+$/i.test(url.pathname)) return await files.send(req, res, 'index.html');
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return json(req, res, 404, { error: 'לא נמצא' });
      // /api/v1 (the other systems of the yeshiva) is authenticated by its own key in the Authorization header, never by the cookie, so there is no origin to check
      if (req.method === 'POST' && !url.pathname.startsWith('/api/v1/')) {
        const reqOrigin = req.headers.origin;
        if (!reqOrigin || (allowedOrigins.size && !allowedOrigins.has(reqOrigin)) || (!allowedOrigins.size && new URL(reqOrigin).host !== req.headers.host)) return json(req, res, 403, { error: 'בקשה ממקור לא מוכר' });
      }
      const big = BIG_BODY.has(`${req.method} ${url.pathname}`);
      // בקשה גדולה (העלאת קובץ) נקראת רק ממי שמחובר: גוף של 24MB לא נקרא בכלל אם אין חיבור
      if (big) { me = await principalFor(req); if (!me) return json(req, res, 401, { error: 'לא מחובר' }); }
      const body = req.method === 'POST' ? await readJson(req, big ? 24_000_000 : 2_000_000) : {};
      if (!big) me = await principalFor(req);
      // עוגייה של חיבור שכבר לא בתוקף: נמחקת, כדי שהדפדפן לא ימשיך לשלוח אותה
      if (!me && cookies(req)[cookieName] && !res.headersSent) res.setHeader('Set-Cookie', clearCookie);
      // משתמש שחייב לבחור סיסמה חדשה (כניסה ראשונה עם סיסמה שקבע המנהל) לא ניגש לשום דבר עד שהחליף אותה
      if (me?.mustChangePassword && !OPEN_BEFORE_PASSWORD.has(`${req.method} ${url.pathname}`)) return json(req, res, 403, { error: 'צריך לבחור סיסמה חדשה לפני שממשיכים', mustChangePassword: true });
      const ip = (req.headers['x-forwarded-for']?.split(',').pop() ?? req.socket.remoteAddress ?? '').trim();
      await botCheck(`${req.method} ${url.pathname}`, body, ip);
      let result;
      try { result = await route({ req, res, body, me, ip, url }); }
      finally { if (req.method === 'POST') { principals.clear(); cache.noteWrite(); } }   // אחרי כתיבה: הבקשה הבאה רואה נתונים עדכניים
      if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${(performance.now() - started).toFixed(1)}`);
      if (result?.handled) return;                                   // הנתיב כתב את התשובה בעצמו (הזרמה)
      if (result?.raw) {                                             // קובץ בינארי (תמונה, מסמך)
        res.writeHead(200, { 'Content-Type': result.type, 'Cache-Control': result.cache ?? 'private, no-store',
          ...(result.filename ? { 'Content-Disposition': `${result.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(result.filename)}` } : {}) });
        return res.end(result.raw);
      }
      return await json(req, res, 200, result);
    } catch (error) {
      // מזהה או תאריך לא תקינים שהגיעו עד המסד (למשל id שאינו מספר): בקשה שגויה, לא תקלה בשרת
      if (!error.status && ['22P02', '22003', '22007', '22008'].includes(error.code) && !res.headersSent) return json(req, res, 400, { error: 'בקשה לא תקינה' });
      const status = error.status ?? 500;
      if (res.headersSent) { if (status >= 500) console.error(error); try { res.end(); } catch { /* החיבור כבר נסגר */ } return; }
      if (status < 500) {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        return json(req, res, status, { error: error.message, ...(error.extra && typeof error.extra === 'object' ? error.extra : {}), ...(error.code ? { code: error.code } : {}), ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
          ...(error.botCheck ? { botCheck: true } : {}), ...(error.reason === 'read-only' ? { readOnly: true } : {}) });
      }
      // תקלה בשרת או בשירות חיצוני: המשתמש מקבל קוד שגיאה, והפרטים נשמרים ברשימת התקלות תחת אותו קוד,
      // כך שמנהל המערכת יכול למצוא בדיוק מה קרה (ניהול ← יומנים ותקלות, חיפוש לפי הקוד).
      const code = errorCode(status);
      console.error(code, error);
      recordFault(db, { kind: 'server', severity: 'error', summary: `תקלה בשרת (קוד ${code})`, userId: me?.id ?? null,
        details: { code, route: `${req.method} ${url.pathname}`, status, message: String(error.message ?? '').slice(0, 400), stack: String(error.stack ?? '').split('\n').slice(1, 6).map(l => l.trim()).join(' | ').slice(0, 900) } }).catch(() => {});
      // תקלה עם הסבר מוכן (למשל "Gmail עמוס כרגע") מוצגת כמו שהיא; תקלה לא צפויה מקבלת ניסוח כללי
      return json(req, res, status, { error: error.status ? error.message : 'תקלה זמנית. נסה שוב.', code });
    }
  });
  // round 16: one round of a background job on demand (tests and the demo; in production the intervals above run them)
  server.runJob = name => (name === 'watchDelivery' ? messageRoutes.watchDelivery?.() : name === 'scheduledSends' ? queue.tick() : name === 'resumeSends' ? messageRoutes.resumeInterrupted?.()
    : name === 'purgeScheduledFiles' ? queue.purgeFiles(true) : null);
  // SIGTERM (src/main.mjs): stop taking scheduled messages and bulk recipients; what was taken and not started goes back to the queue
  server.stopClaiming = () => { shutdown.stopping = true; };
  // tests: the two throttles, to check what capacity each got (test/throttle-capacity.test.mjs)
  server.throttles = { signIn: throttle, mesh: meshThrottle };
  return server;
}

function lazyDemoMail(db) {
  let svc = null;
  const get = async () => (svc ??= createDemoMailService((await db.query(`SELECT s.first_name, s.last_name, f.father_email FROM students s
    JOIN student_families sf ON sf.student_id = s.id JOIN families f ON f.id = sf.family_id WHERE f.father_email IS NOT NULL ORDER BY s.id LIMIT 8`)).rows
    .map(r => ({ name: `משפחת ${r.last_name}`, email: r.father_email }))));
  return {
    demo: true,
    get sent() { return svc?.sent ?? []; },
    accounts: async () => (await get()).accounts(),
    listThreads: async (...a) => (await get()).listThreads(...a),
    getThread: async (...a) => (await get()).getThread(...a),
    markRead: async (...a) => (await get()).markRead(...a),
    star: async (...a) => (await get()).star(...a),
    attachment: async (...a) => (await get()).attachment(...a),
    send: async (...a) => (await get()).send(...a),
    move: async (...a) => (await get()).move(...a),
    drafts: async (...a) => (await get()).drafts(...a),
    saveDraft: async (...a) => (await get()).saveDraft(...a),
    deleteDraft: async (...a) => (await get()).deleteDraft(...a),
    archiveNotices: async (...a) => (await get()).archiveNotices(...a),
  };
}

function requirePermission(me, permission) {
  if (!me) throw httpError(401, 'לא מחובר');
  if (!can(me, permission)) throw httpError(403, 'אין הרשאה');
}

const httpError = (status, message) => Object.assign(new Error(message), { status });
/** קוד שגיאה קצר שאפשר להקריא בטלפון: E500-K7QM2P (בלי אותיות שמתבלבלות) */
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const errorCode = status => `E${status}-${Array.from(randomBytes(6), b => CODE_CHARS[b % CODE_CHARS.length]).join('')}`;
const normEmail = v => String(v ?? '').trim().toLowerCase();

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? '').split(';').map(c => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, v.join('=')]));
}

async function readJson(req, limit = 2_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413, 'הקובץ או הבקשה גדולים מדי');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw httpError(400, 'בקשה לא תקינה'); }
}

/**
 * תשובת JSON, דחוסה. לבקשות קריאה מצורף ETag: דפדפן שכבר מחזיק את אותה תשובה מקבל 304 בלי גוף,
 * וכך רענון של מסך שלא השתנה כמעט לא צורך רשת.
 */
async function json(req, res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  if (req.method === 'GET' && status === 200) {
    headers.ETag = etagOf(body);
    if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers); return res.end(); }
  }
  const packed = await compress(req, body).catch(() => null);
  if (packed) headers['Content-Encoding'] = packed.encoding;
  res.writeHead(status, headers);
  res.end(packed ? packed.body : body);
}

/**
 * framable: דף התחזוקה של האזור האישי מוצג על ידי Heroku בתוך מסגרת, ולכן רק לו מותר להיות מוטמע.
 * bot: כש־Cloudflare Turnstile מוגדר, מותר לטעון את הסקריפט ואת המסגרת שלו (challenges.cloudflare.com), ושום דבר אחר מבחוץ.
 */
function setSecurityHeaders(res, framable = false) {
  // Cloudflare מותר תמיד (גם כשהבדיקה כבויה): הדף נשמר במכשיר עם הכותרות שלו (לעבודה בלי אינטרנט), ועותק שנשמר לפני שהבדיקה
  // הופעלה חסם את הסקריפט שלה, כך שבכל כניסה הופיע "בדיקת האבטחה של Cloudflare לא נטענה". זו כתובת אחת וקבועה של Cloudflare בלבד.
  const cf = ' https://challenges.cloudflare.com';
  res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'${cf}; frame-src https://challenges.cloudflare.com; connect-src 'self'; object-src 'none'; frame-ancestors ${framable ? '*' : "'none'"}; base-uri 'none'; form-action 'self'`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!framable) res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-get=(self), publickey-credentials-create=(self)');
}

/** בהדגמה ובבדיקות: לא שולחים באמת, רק רושמים. */
export function demoTransports(log = []) {
  return {
    log,
    sms: async (phone, text) => { log.push({ channel: 'sms', to: phone, text }); return { simulated: true }; },
    email: async (to, subject, text, opts = {}) => { log.push({ channel: 'email', to, subject, text, cc: opts.cc ?? [], bcc: opts.bcc ?? [], ...(opts.html ? { html: opts.html } : {}), ...(opts.attachments?.length ? { attachments: opts.attachments.map(a => ({ name: a.name, mime: a.mime, size: a.bytes.length })) } : {}), ...(opts.account ? { account: opts.account } : {}), ...(opts.replyTo ? { replyTo: opts.replyTo } : {}) }); return { simulated: true }; },
  };
}
