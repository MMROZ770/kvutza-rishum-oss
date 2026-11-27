// הפעלה: `npm start` = הדגמה עם נתונים מומצאים; `npm run hosted` = ייצור (Heroku).
import { once } from 'node:events';
import http from 'node:http';
import { createWhatsApp } from './integrations/whatsapp.mjs';
import { fireMailReminders, archiveSmsNotices } from './mail.mjs';
import { openMemoryDb, openPostgres } from './db.mjs';
import { createApp } from './server.mjs';
import { createTurnstile } from './turnstile.mjs';
import { seedDemo, seedShowcase, DEMO_USERS, SHOWCASE_USERS } from './seed-demo.mjs';
import { seedAdmissions } from './adm-seed.mjs';
import { internalCipher } from './security.mjs';
import { randomBytes } from 'node:crypto';
import { createEvant, createEvantViaConnector, deliveryOf } from './integrations/evant.mjs';
import { createGlobalSms } from './integrations/globalsms.mjs';
import { createGmail, loadToken } from './integrations/google.mjs';
import { reconcileInterruptedSends } from './messages.mjs';
import { createMailService } from './integrations/mail-service.mjs';
import { createAi } from './ai.mjs';
import { intlPhone } from './phones.mjs';
import { cacheFor } from './cache.mjs';
import { createDaataSync } from './sync.mjs';
import { createPlayIntegrity } from './integrations/play-integrity.mjs';
import { recordFault } from './faults.mjs';
import { getSetting } from './store.mjs';
import { localDate } from './schedule.mjs';
import { admissionCodeText, loginCodeText } from './code-messages.mjs';

const demo = process.argv.includes('--demo');
const port = Number(process.env.PORT ?? (demo ? 4180 : 3000));

const cipher = internalCipher(process.env.RISHUM_INTERNAL_KEY ?? (demo ? randomBytes(32).toString('hex') : undefined));

let db;
if (demo) {
  db = await openMemoryDb();
  await seedDemo(db);
  await seedShowcase(db, cipher);
  await seedAdmissions(db, cipher);          // round 12: invented applicants, forms and correspondence for the admission screens
} else {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  db = await openPostgresPatiently(process.env.DATABASE_URL);
  await bootstrapAdmin(db);
  await reconcileInterruptedSends(db);
}

/**
 * פתיחת המסד עם המתנה: אם המסד לא זמין (עובר לשרת גיבוי, תחזוקה), לא יוצאים מהתהליך.
 * יציאה גורמת ל־Heroku לסמן את השרת כ"קרס" ולחכות עד 20 דקות לפני ניסיון נוסף.
 * במקום זה תופסים את הפורט מיד (Heroku דורש תוך 60 שניות), עונים "המערכת עולה מחדש" (503 עם קוד E_START),
 * ומנסים שוב כל כמה שניות עד שהמסד חוזר. הטאבלטים ממשיכים לרשום במכשיר ושולחים כשהשרת חוזר.
 */
async function openPostgresPatiently(url) {
  let holder = null;
  let delay = 2000;
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      const opened = await openPostgres(url);
      if (holder) await new Promise(resolve => holder.close(() => resolve()));
      if (attempt > 1) {
        const seconds = Math.round((Date.now() - started) / 1000);
        console.log(`database back after ${attempt - 1} failed attempts (${seconds}s)`);
        opened.query(`INSERT INTO faults (kind, severity, summary, details) VALUES ('server', 'warn', $1, $2)`,
          [`המסד לא היה זמין בהפעלת השרת. השרת חיכה ${seconds} שניות עד שהמסד חזר, בלי לקרוס.`, JSON.stringify({ attempts: attempt - 1, seconds })]).catch(() => {});
      }
      return opened;
    } catch (error) {
      console.error(`database unavailable (attempt ${attempt}): ${error.message}`);
      holder ??= holdPort(port);
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 15_000);
    }
  }
}

/** שרת זמני שתופס את הפורט בזמן שהמסד חוזר. כל בקשה מקבלת 503 עם הסבר וזמן לניסיון חוזר. */
function holdPort(listenPort) {
  const message = 'המערכת עולה מחדש. הרישומים נשמרים במכשיר ויישלחו לבד בעוד רגע.';
  return http.createServer((req, res) => {
    const api = req.url?.startsWith('/api/') || req.url?.startsWith('/mcp');
    res.writeHead(503, { 'Content-Type': api ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', 'Retry-After': '10', 'Cache-Control': 'no-store' });
    res.end(api ? JSON.stringify({ error: message, code: 'E_START', restarting: true })
      : `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="10"><title>מערכת הרישום</title><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;background:#f4f1ea;color:#2c2c2c"><h1 style="font-size:20px">${message}</h1><p>הדף יתרענן לבד.</p></body></html>`);
  }).listen(listenPort);
}

/** בהפעלה הראשונה, כשאין עדיין אף משתמש: יוצרים את חשבון האדמין מ־RISHUM_BOOTSTRAP_ADMIN ("מייל|טלפון|שם"). */
async function bootstrapAdmin(db) {
  const spec = process.env.RISHUM_BOOTSTRAP_ADMIN;
  if (!spec) return;
  const { rows } = await db.query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n > 0) return;
  const [email, phone, name] = spec.split('|').map(x => x.trim());
  await db.query("INSERT INTO users (id, display_name, email, phone, role, created_by) VALUES ('admin', $1, $2, $3, 'admin', 'bootstrap')",
    [name || 'אדמין', email.toLowerCase(), intlPhone(phone)]);
  await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES ('bootstrap', 'user.create', 'user', 'admin')");
  console.log('bootstrap admin created');
}

// שני ספקי SMS: איבנט למספרים אמריקאיים, ו־GlobalSMS למספרים ישראליים (בשם השולח המאומת של הישיבה).
// הספק פתח לחשבון כתובת שמקבלת בקשות מכל IP (sapi), ולכן אין צורך בשרת מתווך. מתווך משמש רק אם הוגדר במפורש ב־GLOBALSMS_PROXY_URL.
const evant = process.env.EVANT_MCP_TOKEN ? createEvantViaConnector({ token: process.env.EVANT_MCP_TOKEN })
  : process.env.EVANT_API_KEY ? createEvant({ apiKey: process.env.EVANT_API_KEY }) : null;
const israelSms = demo || !process.env.GLOBALSMS_API_KEY ? null : createGlobalSms({ apiKey: process.env.GLOBALSMS_API_KEY, sender: process.env.GLOBALSMS_SENDER || 'KVUTZA770',
  proxyUrl: process.env.GLOBALSMS_PROXY_URL || undefined, host: process.env.GLOBALSMS_HOST || undefined });
// opts (round 11 P1): the signature of this message ({ signatureMode: 'omit' | 'custom', signatureReason, customSignature }), Evant only
async function sendSms(phone, text, opts) {
  if (intlPhone(phone)?.startsWith('+972')) {
    if (!israelSms) throw Object.assign(new Error('שליחת SMS למספר ישראלי עדיין לא הוגדרה'), { status: 503 });
    return israelSms.sendSms(phone, text);
  }
  if (!evant) throw Object.assign(new Error('שליחת SMS לא הוגדרה'), { status: 503 });
  return opts ? evant.sendSms(phone, text, opts) : evant.sendSms(phone, text);
}

// שליחת הודעות אמיתית רק בייצור. בהדגמה הכל מדומה (createApp משתמש ב־demoTransports).
const transports = demo ? undefined : {
  sms: sendSms,
  // round 16: the delivery state of a message Evant sent (its id from the send): 'delivered' | 'failed' | 'queued'
  smsStatus: evant?.getMessage ? async ref => deliveryOf(await evant.getMessage(ref)) : null,
  smsIsrael: !!israelSms,
  email: async (to, subject, text, { cc = [], bcc = [], html = null, attachments = [], account = '', replyTo = null } = {}) => {
    // account: תיבה אחרת שחוברה למערכת (למשל לסיכומי הנוכחות של האזור האישי, סבב 12). ריק = תיבת ההנהלה.
    // תיבה שהוגדרה ולא חוברה היא תקלה גלויה, לא שליחה שקטה מתיבת ההנהלה.
    const name = /^[a-z0-9_-]{1,40}$/.test(String(account || '')) ? String(account) : 'hanhala';
    const token = await loadToken(name);
    if (!token) throw new Error(name === 'hanhala' ? 'שליחת מייל לא הוגדרה' : `תיבת המייל "${name}" לא חוברה למערכת`);
    // מייל בעותק מוסתר בלבד: "אל" הוא החשבון עצמו
    return createGmail(token).sendText({ to: to || 'hanhala@school.example', subject, text, cc, bcc, html, attachments, replyTo });
  },
};

// סנכרון שוטף מדעתא: רק בייצור, וכשמפתח הקריאה מדעתא מוגדר
// וואטסאפ (WhatsApp Cloud API): פעיל כשמוגדרים מפתח הגישה ומזהה המספר העסקי
const whatsapp = demo || !process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_ID ? undefined : createWhatsApp({
  token: process.env.WHATSAPP_TOKEN, phoneId: process.env.WHATSAPP_PHONE_ID, wabaId: process.env.WHATSAPP_WABA_ID || undefined,
  appSecret: process.env.WHATSAPP_APP_SECRET || undefined, verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || undefined, version: process.env.WHATSAPP_API_VERSION || undefined });
const loginTemplate = process.env.WHATSAPP_LOGIN_TEMPLATE || null;
/**
 * A verification code by WhatsApp: the approved authentication template (WHATSAPP_LOGIN_TEMPLATE, category AUTHENTICATION, with
 * a "copy code" button). The code is the body's only parameter and the button's. The same for the sign-in here, the admission
 * form and the parents' portal; whether it is used at all is the switch "קודי אימות גם בוואטסאפ" (src/wa-codes.mjs).
 */
async function whatsappCode(phone, code) {
  if (!phone) throw Object.assign(new Error('לא מוגדר מספר טלפון'), { status: 400 });
  if (!whatsapp || !loginTemplate) throw Object.assign(new Error('קוד בוואטסאפ עדיין לא הוגדר'), { status: 503 });
  return whatsapp.sendTemplate(phone, loginTemplate, process.env.WHATSAPP_LOGIN_LANGUAGE || 'he', [code], { button: code });
}

const sync = demo || !process.env.DAATA_API_KEY ? undefined : createDaataSync({ db });
// round 22: Play Integrity for the phone app, only when its service account is configured (src/integrations/play-integrity.mjs).
// A setting that is not a service account key does not stop the server: a fault is recorded and Play Integrity stays off.
let playIntegrity = null;
if (!demo && process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT) {
  try {
    playIntegrity = createPlayIntegrity({ serviceAccount: process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT, packageName: process.env.PLAY_INTEGRITY_PACKAGE || undefined });
  } catch (error) {
    console.error('play integrity off:', error.message);
    recordFault(db, { kind: 'server', severity: 'error', summary: 'ההגדרה PLAY_INTEGRITY_SERVICE_ACCOUNT לא תקינה (לא מפתח של חשבון שירות). אימות Play Integrity כבוי, ורק "מכשיר מהימן" פותח קוד אישי בטלפון.' }).catch(() => {});
  }
}
const mailService = demo ? undefined : createMailService();

const server = createApp({
  jobs: !demo,
  db,
  demo,
  sync,
  transports,
  // תיבות המייל, שיחות הסמס הנכנסות והעוזר: רק בייצור. בהדגמה createApp משתמש בגרסאות מדומות.
  mail: mailService,
  sms: demo || !process.env.EVANT_MCP_TOKEN ? undefined : createEvantViaConnector({ token: process.env.EVANT_MCP_TOKEN }),
  israelSms: israelSms ?? undefined,
  whatsapp, loginWhatsApp: !!(whatsapp && loginTemplate),
  whatsappCode: demo ? undefined : whatsappCode,
  ai: demo ? undefined : createAi() ?? undefined,
  origin: process.env.RISHUM_ORIGIN,
  // Cloudflare Turnstile ("אני לא רובוט") בכניסה: פעיל רק כששני המשתנים מוגדרים. בהדגמה אפשר לנסות עם מפתחות הבדיקה של Cloudflare.
  turnstile: createTurnstile({ siteKey: process.env.TURNSTILE_SITE_KEY, secret: process.env.TURNSTILE_SECRET_KEY }),
  cipher,
  playIntegrity,
  // round 12, new-students admission: the public site's host name (TALMIDIM_HOST, e.g. talmidim.school.example), and the verification code
  // sent to a phone or an e-mail that someone typed in a public form. In the demo the code is shown on the page instead.
  admissionsHost: process.env.TALMIDIM_HOST || undefined,
  admissionCode: demo ? undefined : async (target, channel, code) => {
    const text = admissionCodeText(code);
    if (channel === 'sms') return void await sendSms(target.phone, text);
    if (channel === 'whatsapp') return void await whatsappCode(target.phone, code);
    const token = await loadToken('hanhala');
    if (!token) throw Object.assign(new Error('שליחת מייל עדיין לא הוגדרה'), { status: 503 });
    await createGmail(token).sendText({ to: target.email, subject: 'קוד אימות לטופס הרישום', text });
  },
  sendCode: async (user, channel, code) => {
    const text = loginCodeText(code);
    if (channel === 'sms') {
      if (!user.phone) throw Object.assign(new Error('לא מוגדר מספר טלפון לחשבון'), { status: 400 });
      await sendSms(user.phone, text);
      return;
    }
    if (channel === 'whatsapp') {
      if (!user.phone) throw Object.assign(new Error('לא מוגדר מספר טלפון לחשבון'), { status: 400 });
      // קוד אימות נשלח בתבנית מאושרת מסוג "אימות" (הקוד מופיע בגוף ההודעה ובכפתור ההעתקה)
      await whatsappCode(user.phone, code);
      return;
    }
    const token = await loadToken('hanhala');
    if (!token) throw Object.assign(new Error('שליחת מייל עדיין לא הוגדרה'), { status: 503 });
    await createGmail(token).sendText({ to: user.email, subject: `קוד הכניסה למערכת הרישום: ${code}`, text });
  },
}).listen(port, demo ? '127.0.0.1' : undefined);
await once(server, 'listening');

// טוענים את נתוני השנה לזיכרון כבר עכשיו, כדי שגם המסך הראשון אחרי הפעלה ייפתח מיד
getSetting(db, 'report_start', '2026-10-12').then(from => cacheFor(db).warm(from, localDate())).then(() => console.log('cache warm'), error => console.error('cache warm failed', error.message));

sync?.start();

// reminders on mail threads: checked once a minute
setInterval(() => fireMailReminders(db, { transports, mail: mailService, whatsapp }).catch(error => console.error('mail reminders', error.message)), 60_000).unref();
// SMS notices that Evant sends to the mailbox leave the inbox (archived and marked read), so they do not flood it
if (mailService) {
  const sweep = () => archiveSmsNotices(db, mailService).then(n => { if (n) console.log(`archived ${n} SMS notices`); }, error => console.error('archive notices', error.message));
  setTimeout(sweep, 20_000).unref();
  setInterval(sweep, 2 * 60_000).unref();
}

if (demo) {
  console.log(`מערכת הרישום (הדגמה): http://127.0.0.1:${port}/`);
  for (const [role, u] of Object.entries({ ...DEMO_USERS, ...SHOWCASE_USERS })) console.log(`  ${role}: ${u.email} / ${u.password}`);
} else {
  console.log(`listening on ${port}`);
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  // stop taking scheduled messages and bulk recipients first (task 4.13): the next server goes on from them
  process.on(signal, () => { server.stopClaiming?.(); server.close(() => db.close().then(() => process.exit(0))); });
}
