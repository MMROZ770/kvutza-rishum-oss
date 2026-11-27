// קבלת תלמידים חדשים (סבב 12): חיבור כל חלקי המודול לשרת.
//
// כל חלק הוא קובץ src/adm-*.mjs שמחזיר { routes, ...פונקציות לשימוש שאר החלקים }, ומקבל את אותו ctx:
//   ctx.forms     בונה השאלות והטפסים (src/adm-forms.mjs)
//   ctx.pub       האתר הציבורי talmidim.school.example (src/adm-public.mjs): רק דרך handle, לא ב־routes
//   ctx.pipeline  מעקב המועמדים ותיק המועמד (src/adm-pipeline.mjs)
//   ctx.flow      דירוג, אסיפת היכרות והעברה למסד התלמידים (src/adm-flow.mjs)
//   ctx.match     התאמת טפסים ורשומות לאותו מועמד, כפילויות, מיזוג ופיצול (src/adm-match.mjs)
//   ctx.messages  תכתובת, תבניות והמתנה לתשובה (src/adm-messages.mjs)
//   ctx.office    החיבור למשרד הגשמי, והדיווח לאיגוד (src/adm-office.mjs)
// אירועים: חלק שכתב שינוי קורא ל־ctx.emit(kind, applicantId, data), וכל חלק שיש לו onEvent מקבל אותו (שגיאה בחלק אחד לא עוצרת את האחרים).
import { viaPortal } from './adm-proxy.mjs';
import { recordFault } from './faults.mjs';
import { admSettings, saveAdmSettings, needAdm, admCan, fail, publicSiteMode } from './adm-core.mjs';
import { admForms } from './adm-forms.mjs';
import { admPublic } from './adm-public.mjs';
import { admPipeline } from './adm-pipeline.mjs';
import { admFlow } from './adm-flow.mjs';
import { admMatch } from './adm-match.mjs';
import { admMessages } from './adm-messages.mjs';
import { admOffice } from './adm-office.mjs';

/** נתיבי צוות שמקבלים קובץ (גוף גדול, רק למשתמש מחובר) */
export const ADM_BIG_BODY = ['POST /api/admissions/file', 'POST /api/admissions/assembly/scans', 'POST /api/admissions/import/parse', 'POST /api/admissions/submission/save'];

const PARTS = ['forms', 'pipeline', 'flow', 'match', 'messages', 'office'];

/**
 * @param {object} deps db, cipher, transports ({ sms, email, log? }), whatsapp (() => client | null), mail, sms, ai, now, demo, routes (כל נתיבי השרת),
 *   turnstile, throttle, guard, reminders (personal.reminders), afterWrite (ריקון מטמונים אחרי כתיבה שלא עברה בנתיב רגיל),
 *   sendCode ((target: { phone?, email? }, channel, code) => Promise): שליחת קוד אימות לממלא טופס; publicHostName: שם המתחם של האתר הציבורי
 */
export function admissionsModule(deps) {
  const hostName = String(deps.publicHostName ?? '').trim().toLowerCase();
  const ctx = {
    ...deps,
    /** האם הבקשה הגיעה למתחם של האתר הציבורי. בהדגמה ובבדיקות: כל מתחם שמתחיל ב־talmidim. (למשל talmidim.localhost:4231) */
    isPublicHost(req) {
      const host = viaPortal(req)?.host ?? String(req?.headers?.host ?? '').toLowerCase().split(':')[0];
      if (!host) return false;
      return hostName ? host === hostName : !!deps.demo && host.startsWith('talmidim.');
    },
    /** כתובת הבסיס של האתר הציבורי, לקישורים בהודעות. בהדגמה: לפי הבקשה הנוכחית אם יש, אחרת talmidim.localhost */
    publicBase(req = null) {
      if (hostName) return `https://${hostName}`;
      const host = String(req?.headers?.host ?? '');
      const port = host.includes(':') ? host.split(':').pop() : String(process.env.PORT ?? 4180);
      return `http://talmidim.localhost:${port}`;
    },
  };
  /** אירוע במודול: מועבר לכל חלק שמאזין. שגיאה נרשמת בתקלות ולא עוצרת את הפעולה שגרמה לאירוע. */
  ctx.emit = async (kind, applicantId, data = {}) => {
    for (const name of PARTS) {
      const fn = ctx[name]?.onEvent;
      if (!fn) continue;
      try { await fn(kind, applicantId, data); } catch (error) {
        console.error('admissions event', kind, name, error);
        recordFault(deps.db, { kind: 'admissions', severity: 'warn', summary: `קבלת תלמידים: פעולת המשך נכשלה (${kind} ← ${name})`, details: { kind, part: name, applicantId, message: String(error.message ?? '').slice(0, 300) } }).catch(() => {});
      }
    }
  };

  ctx.forms = admForms(ctx);
  ctx.match = admMatch(ctx);
  ctx.pipeline = admPipeline(ctx);
  ctx.flow = admFlow(ctx);
  ctx.messages = admMessages(ctx);
  ctx.office = admOffice(ctx);
  ctx.pub = admPublic(ctx);

  const routes = {
    // מה המשתמש רשאי לעשות במודול, וההגדרות הכלליות שלו (למסכים)
    'GET /api/admissions/me': async ({ me }) => {
      needAdm(me, 'any');
      const settings = await admSettings(deps.db);
      // publicSite: the mode in effect (null in the saved settings = 'staff' on the real server); publicHost: whether the site has its address yet
      return { can: { view: admCan(me, 'view'), manage: admCan(me, 'manage'), grade: admCan(me, 'grade') }, settings: { ...settings, publicSite: publicSiteMode(settings, deps.demo) }, publicBase: ctx.publicBase(), publicHost: hostName || null };
    },
    'POST /api/admissions/settings': async ({ me, body }) => {
      needAdm(me, 'manage');
      const patch = body?.settings && typeof body.settings === 'object' ? body.settings : null;
      if (!patch) throw fail(400, 'לא נשלחו הגדרות');
      return { settings: await saveAdmSettings(deps.db, me, cleanSettings(patch)) };
    },
  };
  for (const name of PARTS) Object.assign(routes, ctx[name]?.routes ?? {});

  return {
    routes,
    isPublicHost: ctx.isPublicHost,
    /** כל בקשה למתחם הציבורי נענית כאן, ורק כאן (שום מסך או נתיב של הצוות לא זמין שם) */
    handle: (req, res, url) => ctx.pub.handle(req, res, url),
    /** round 22: the public site's daily SMS cap, which the portal's codes by SMS (to an Israeli number) share */
    smsCapReached: () => ctx.pub.smsCapReached(),
    /** הודעה נכנסת (סמס או וואטסאפ) שהשרת קיבל: אם השולח מועמד, היא נכנסת לתכתובת שלו */
    incoming: (channel, message) => Promise.resolve(ctx.messages.incoming?.(channel, message)).catch(error => console.error('admissions incoming', error.message)),
    /** עבודות רקע (רק בשרת האמיתי) */
    start() { for (const name of [...PARTS, 'pub']) { try { ctx[name]?.start?.(); } catch (error) { console.error('admissions start', name, error.message); } } },
    ctx,
  };
}

function cleanSettings(patch) {
  const out = {};
  const bool = k => { if (patch[k] !== undefined) out[k] = !!patch[k]; };
  const num = (k, min, max) => { if (patch[k] !== undefined && Number.isFinite(Number(patch[k]))) out[k] = Math.min(max, Math.max(min, Number(patch[k]))); };
  for (const k of ['autoApprove', 'slaRemind', 'showStatusToApplicant', 'showDecisionToApplicant', 'sensitiveAnswers']) bool(k);
  num('slaDays', 1, 60); num('recommendationDays', 1, 120); num('smsDailyCap', 0, 20000); num('matchAuto', 0.5, 1); num('matchSuggest', 0.2, 1);
  if (['manual', 'arrived', 'approved'].includes(patch.handover)) out.handover = patch.handover;
  if (['maintenance', 'staff', 'pilot', 'open'].includes(patch.publicSite)) out.publicSite = patch.publicSite;
  // round 16: the pilot and block lists: emails (lower case) and phones (digits), one per item, at most 500
  const contacts = v => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[\n,;]+/)).map(x => String(x).trim()).filter(Boolean)
    .map(x => (x.includes('@') ? x.toLowerCase() : x.replace(/[^\d+]/g, ''))).filter(x => (x.includes('@') ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) : x.replace(/\D/g, '').length >= 7)))].slice(0, 500);
  if (patch.publicPilot !== undefined) out.publicPilot = contacts(patch.publicPilot);
  if (patch.publicBlocked !== undefined) out.publicBlocked = contacts(patch.publicBlocked);
  if (patch.publicClosedAllow !== undefined) out.publicClosedAllow = contacts(patch.publicClosedAllow);
  if (Array.isArray(patch.seasons) && patch.seasons.length && patch.seasons.length <= 20) {
    const seasons = patch.seasons.map(s => ({ id: String(s?.id ?? '').trim().slice(0, 12), title: String(s?.title ?? '').trim().slice(0, 60), kvutzaYear: String(s?.kvutzaYear ?? '').trim().slice(0, 12) }))
      .filter(s => /^[\w-]{1,12}$/.test(s.id) && s.title);
    if (seasons.length) out.seasons = seasons;
  }
  if (typeof patch.season === 'string' && /^[\w-]{1,12}$/.test(patch.season)) out.season = patch.season;
  return out;
}
