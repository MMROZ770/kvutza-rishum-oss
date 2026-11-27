// קבלת תלמידים: "רשימה חיה" לאיגוד תלמידי הקבוצה ולמשרד הגשמי.
//
// במקום לשלוח להם רשימות: כל אחד מהם מקבל קישור מוגן לקריאה בלבד, שמציג תמיד את התלמידים של המחזור הנוכחי
// שאושרו לשיבוץ במסלול שלו (או במסלול "המשרד והאיגוד"). בלי כניסה למערכת: מי שמחזיק בקישור רואה את הרשימה, ולכן:
// 1. במסד נשמר רק גיבוב (sha256) של המפתח שבקישור. הקישור המלא מוצג למנהל פעם אחת, כשהוא נוצר, ואי אפשר לשחזר אותו.
// 2. בדף מופיעים רק השדות שסוכמו: שם, ישיבה, טלפון התלמיד, תאריך ההחלטה, תאריך האישור לשיבוץ, ולאיגוד גם אם נשארו תנאים פתוחים.
//    שום פרט רגיש: לא תעודת זהות או דרכון, לא תשובות לשאלון, לא הערות, דרגות או המלצות, ולא פרטי ההורים.
// 3. קישור שבוטל, שפג תוקפו או שלא קיים נענה באותה תשובה ניטרלית (404). ניסיונות כאלה מאותה כתובת IP נספרים
//    (המתנה שגדלה אחרי כמה כישלונות), וגם קצב הפתיחות מכל כתובת מוגבל. מפתחות ההגבלה מתחילים ב־admlive.
// 4. יצירה וביטול של קישור נרשמים ביומן הביקורת. כל פתיחה מעדכנת "נפתח לאחרונה" ומונה פתיחות.
// הקישורים נשמרים בטבלת settings (מפתח admissions.live.links, מערך), כי אין להם טבלה משלהם.
// הדף עצמו עומד ב־CSP של השרת: בלי סקריפט ובלי style="", העיצוב בקובץ public/adm-live.css.
import { getSetting } from './store.mjs';
import { newId, sha256 } from './security.mjs';
import { formatPhone, intlPhone } from './phones.mjs';
import { hebrewDate } from '../public/hebrew.mjs';
import { openConditions } from '../public/adm-shared.mjs';
import { fail, needAdm, admSettings, seasonTitle, applicantOut, admAudit } from './adm-core.mjs';

const LINKS_KEY = 'admissions.live.links';
/** למי אפשר לתת קישור, ואילו מסלולים כל אחד רואה */
export const LIVE_AUDIENCES = {
  union: { label: 'איגוד תלמידי הקבוצה', short: 'האיגוד', tracks: ['union', 'both'] },
  office: { label: 'המשרד הגשמי', short: 'המשרד', tracks: ['office', 'both'] },
};
/** מה מופיע בדף, לכל קהל (גם המסך של הצוות מציג את זה, כדי שהמנהל יידע מה הצד השני רואה) */
export const LIVE_FIELDS = {
  union: ['שם (משפחה, פרטי)', 'ישיבה', 'טלפון התלמיד', 'תאריך ההחלטה', 'תאריך האישור לשיבוץ', 'האם נשארו תנאים פתוחים'],
  office: ['שם (משפחה, פרטי)', 'ישיבה', 'טלפון התלמיד', 'תאריך ההחלטה', 'תאריך האישור לשיבוץ'],
};
export const LIVE_DAYS = { default: 180, max: 365 };
const MAX_ACTIVE = 40;                                       // קישורים פעילים בבת אחת (כל הקהלים יחד)
const KEEP = 200;                                            // כמה קישורים נשמרים ברשימה (הפעילים תמיד; הישנים שבוטלו נמחקים ראשונים)
const DAY_MS = 86_400_000;
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
const VIEW_RATE = { max: 120, windowMs: 10 * 60_000 };      // פתיחות מאותה כתובת IP
const BAD_RULE = { free: 10, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 };   // קישורים שגויים מאותה כתובת IP
const ZONE = 'America/New_York';
const SITE_TITLE = 'הישיבה המרכזית תומכי תמימים ליובאוויטש 770';

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const isoOf = v => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const dayOf = v => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(d); };
const hebDay = v => { const d = dayOf(v); return d ? hebrewDate(d) : ''; };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** מצב קישור: active | expired | revoked */
export function linkState(link, at = new Date()) {
  if (link?.revokedAt) return 'revoked';
  const t = Date.parse(link?.expiresAt ?? '');
  return Number.isFinite(t) && t > at.getTime() ? 'active' : 'expired';
}
/** קישור כפי שהוא יוצא למסך (בלי הגיבוב) */
function linkOut(l, at) {
  return { id: l.id, audience: l.audience, audienceLabel: LIVE_AUDIENCES[l.audience]?.label ?? l.audience, label: l.label ?? '',
    createdAt: l.createdAt, createdByName: l.createdByName ?? null, expiresAt: l.expiresAt, revokedAt: l.revokedAt ?? null, revokedByName: l.revokedByName ?? null,
    lastOpenedAt: l.lastOpenedAt ?? null, openCount: Number(l.openCount) || 0, state: linkState(l, at) };
}
/** פחות מ־KEEP קישורים: לא נוגעים. יותר: נשארים כל הפעילים, ואחריהם החדשים ביותר מבין השאר */
function prune(links, at) {
  if (links.length <= KEEP) return links;
  const active = links.filter(l => linkState(l, at) === 'active');
  const rest = links.filter(l => linkState(l, at) !== 'active').sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return [...active, ...rest].slice(0, Math.max(KEEP, active.length));
}

/** תא ב־CSV: תמיד במירכאות, ותא שמתחיל בסימן שגיליון עלול לקרוא כנוסחה (= + - @) מקבל גרש לפניו */
const csvCell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };

/**
 * @param {object} ctx כמו בשאר חלקי המודול (src/admissions.mjs): db, guard, now, demo
 * @returns {{ routes: object }}
 */
export function admLive(ctx) {
  const { db } = ctx;
  const now = () => ctx.now?.() ?? new Date();
  const noGuard = { rate: async () => {}, gate: async () => {}, failed: async () => 0 };
  const guard = () => ctx.guard ?? noGuard;

  // ===== שמירה: מערך אחד בטבלת settings, נכתב רק בתוך טרנזקציה שנועלת את השורה =====
  async function readLinks(q) {
    await q.query("INSERT INTO settings (key, value) VALUES ($1, '[]') ON CONFLICT (key) DO NOTHING", [LINKS_KEY]);
    const value = (await q.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [LINKS_KEY])).rows[0]?.value;
    return Array.isArray(value) ? value : [];
  }
  const writeLinks = (q, links) => q.query('UPDATE settings SET value = $2 WHERE key = $1', [LINKS_KEY, JSON.stringify(links)]);
  const allLinks = async () => { const v = await getSetting(db, LINKS_KEY, []); return Array.isArray(v) ? v : []; };

  /** כתובת הבסיס של מסך הצוות (הקישור נענה שם, לא באתר הציבורי) */
  function staffBase(req) {
    const host = String(process.env.CANONICAL_HOST || req?.headers?.host || '').trim();
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return ctx.demo ? `http://localhost:${process.env.PORT ?? 4180}` : 'https://rishum.school.example';
    const proto = String(req?.headers?.['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
    return `${ctx.demo && proto !== 'https' ? 'http' : 'https'}://${host}`;
  }

  /** התלמידים שהקהל רואה: המחזור הנוכחי, אושרו לשיבוץ, במסלול שלו או במסלול המשותף. רק השדות שסוכמו. */
  async function liveRows(season, audience) {
    const rows = (await db.query(`SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL AND approved_at IS NOT NULL
      AND decision IN ('accepted', 'conditional') AND track = ANY($2) ORDER BY last_name, first_name, no LIMIT 3000`, [season, LIVE_AUDIENCES[audience].tracks])).rows.map(applicantOut);
    return rows.map(a => {
      const row = { lastName: a.lastName ?? '', firstName: a.firstName ?? '', yeshiva: a.yeshiva ?? '', phone: a.phone ?? null, decidedAt: isoOf(a.decidedAt), approvedAt: isoOf(a.approvedAt) };
      if (audience === 'union') row.openConditions = openConditions(a).length;
      return row;
    });
  }

  // ===== הדפים =====
  function htmlPage(title, body) {
    return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.png">
<link rel="stylesheet" href="/adm-live.css">
</head>
<body>
${body}
</body>
</html>
`;
  }
  const brand = () => `<p class="live-bh">ב״ה</p>\n<p class="live-org">${esc(SITE_TITLE)}</p>`;

  function livePage({ link, token, rows, season, at }) {
    const aud = LIVE_AUDIENCES[link.audience];
    const union = link.audience === 'union';
    const t = encodeURIComponent(token);
    const time = at.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: ZONE });
    const updated = `${hebrewDate(dayOf(at))}, ${time}`;
    const heads = ['שם', 'ישיבה', 'טלפון התלמיד', 'תאריך ההחלטה', 'אושר לשיבוץ', ...(union ? ['תנאים פתוחים'] : [])];
    const phoneCell = p => {
      const e164 = intlPhone(p);
      if (!p) return '<span class="live-none">—</span>';
      return e164 ? `<a class="live-tel" dir="ltr" href="tel:${esc(e164)}">${esc(formatPhone(e164))}</a>` : `<span dir="ltr">${esc(p)}</span>`;
    };
    const body = rows.map(r => `<tr>
<th scope="row"><span class="live-last">${esc(r.lastName)}</span> ${esc(r.firstName)}</th>
<td data-label="${heads[1]}">${esc(r.yeshiva) || '<span class="live-none">—</span>'}</td>
<td data-label="${heads[2]}">${phoneCell(r.phone)}</td>
<td data-label="${heads[3]}">${esc(hebDay(r.decidedAt))}</td>
<td data-label="${heads[4]}">${esc(hebDay(r.approvedAt))}</td>${union ? `
<td data-label="${heads[5]}">${r.openConditions ? `<span class="live-yes">כן${r.openConditions > 1 ? ` (${r.openConditions})` : ''}</span>` : '<span class="live-no">לא</span>'}</td>` : ''}
</tr>`).join('\n');
    const table = rows.length ? `<div class="live-card">
<table class="live-table">
<caption class="live-sr">התלמידים שאושרו לשיבוץ, לפי שם המשפחה</caption>
<thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>
<tbody>
${body}
</tbody>
</table>
</div>` : '<p class="live-empty">עדיין אין תלמידים שאושרו לשיבוץ במסלול הזה. הרשימה תתעדכן מעצמה כשיאושרו.</p>';
    return htmlPage(`מאושרים לשיבוץ · ${aud.label}`, `<main class="live">
<header class="live-head">
${brand()}
<h1>מאושרים לשיבוץ <span class="live-for">· ${esc(aud.label)}</span></h1>
<p class="live-season">${esc(season)} · <strong>${rows.length}</strong> ${rows.length === 1 ? 'תלמיד' : 'תלמידים'}</p>
<p class="live-updated">עודכן ב־<time datetime="${esc(at.toISOString())}">${esc(updated)}</time></p>
<nav class="live-actions" aria-label="פעולות">
<a class="live-btn" href="?t=${t}">רענון</a>
<a class="live-btn live-btn-2" href="?t=${t}&amp;format=csv" download>הורדה כקובץ CSV</a>
</nav>
</header>
<p class="live-note">ברשימה רק תלמידים שאושרו לשיבוץ: התקבלו, השתתפו באסיפת ההיכרות, ואין להם תנאי שמעכב את השיבוץ.${union ? ' "תנאים פתוחים" הם תנאים שעוד לא הושלמו ואינם מעכבים את השיבוץ.' : ''} הרשימה מתעדכנת בכל פתיחה.</p>
${table}
<footer class="live-foot">
<p>קישור אישי לקריאה בלבד, עבור ${esc(aud.label)}. נא לא להעביר אותו הלאה. הקישור בתוקף עד ${esc(hebDay(link.expiresAt))}.</p>
</footer>
</main>`);
  }
  const notFoundPage = () => htmlPage('הקישור אינו פעיל', `<main class="live live-gone">
<header class="live-head">
${brand()}
<h1>הקישור אינו פעיל</h1>
</header>
<p>ייתכן שהקישור הועתק חלקית, שפג תוקפו או שבוטל. לקבלת קישור חדש אפשר לפנות להנהלת הישיבה.</p>
</main>`);
  const busyPage = () => htmlPage('נא לנסות שוב מאוחר יותר', `<main class="live live-gone">
<header class="live-head">
${brand()}
<h1>נא לנסות שוב בעוד כמה דקות</h1>
</header>
<p>הרשימה נפתחה פעמים רבות בזמן קצר מאותו מקום. אפשר לנסות שוב בעוד כמה דקות.</p>
</main>`);

  function liveCsv({ link, rows }) {
    const union = link.audience === 'union';
    const head = ['שם משפחה', 'שם פרטי', 'ישיבה', 'טלפון התלמיד', 'תאריך ההחלטה', 'אושר לשיבוץ', ...(union ? ['תנאים פתוחים'] : [])];
    const lines = rows.map(r => [r.lastName, r.firstName, r.yeshiva, r.phone ? formatPhone(r.phone) : '', hebDay(r.decidedAt), hebDay(r.approvedAt),
      ...(union ? [r.openConditions ? `כן${r.openConditions > 1 ? ` (${r.openConditions})` : ''}` : 'לא'] : [])]);
    return `﻿${[head, ...lines].map(l => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  const routes = {
    // יצירת קישור חדש. הקישור המלא חוזר עכשיו בלבד: במסד נשמר רק הגיבוב שלו.
    'POST /api/admissions/live/create': async ({ me, body, req }) => {
      needAdm(me, 'manage');
      const audience = String(body?.audience ?? '');
      if (!Object.hasOwn(LIVE_AUDIENCES, audience)) throw fail(400, 'צריך לבחור למי הקישור: לאיגוד או למשרד');
      const label = clean(body?.label, 80);
      let days = LIVE_DAYS.default;
      if (body?.days != null && body.days !== '') {
        days = Number(body.days);
        if (!Number.isInteger(days) || days < 1 || days > LIVE_DAYS.max) throw fail(400, `תוקף הקישור: בין יום אחד ל־${LIVE_DAYS.max} ימים`);
      }
      const at = now();
      const token = newId(32);
      const link = { id: `lv-${newId(9)}`, audience, label, hash: sha256(token), createdBy: me.id, createdByName: me.name ?? null, createdAt: at.toISOString(),
        expiresAt: new Date(at.getTime() + days * DAY_MS).toISOString(), revokedAt: null, revokedBy: null, revokedByName: null, lastOpenedAt: null, openCount: 0 };
      await db.tx(async q => {
        const links = await readLinks(q);
        if (links.filter(l => linkState(l, at) === 'active').length >= MAX_ACTIVE) throw fail(400, `יש כבר ${MAX_ACTIVE} קישורים פעילים. צריך לבטל קישור שאינו בשימוש לפני שיוצרים חדש.`);
        await writeLinks(q, prune([link, ...links], at));
        await admAudit(q, me, 'live.create', link.id, { audience, label, days, expiresAt: link.expiresAt });
      });
      const path = `/api/admissions/live?t=${token}`;
      return { link: linkOut(link, at), url: `${staffBase(req)}${path}`, path };
    },

    // הקישורים שנוצרו (בלי המפתחות): מתי נוצרו, עד מתי בתוקף, מתי נפתחו וכמה פעמים
    'GET /api/admissions/live/links': async ({ me, url }) => {
      needAdm(me, 'manage');
      const audience = url?.searchParams?.get('audience') ?? '';
      if (audience && !Object.hasOwn(LIVE_AUDIENCES, audience)) throw fail(400, 'קהל לא מוכר');
      const at = now();
      const links = (await allLinks()).filter(l => !audience || l.audience === audience)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(l => linkOut(l, at));
      return { links, audiences: Object.entries(LIVE_AUDIENCES).map(([key, a]) => ({ key, label: a.label, fields: LIVE_FIELDS[key] })),
        defaultDays: LIVE_DAYS.default, maxDays: LIVE_DAYS.max };
    },

    // ביטול קישור: מהרגע הזה הוא נענה כמו קישור שלא קיים
    'POST /api/admissions/live/revoke': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = clean(body?.id, 40);
      if (!id) throw fail(400, 'חסר מזהה קישור');
      const at = now();
      const out = await db.tx(async q => {
        const links = await readLinks(q);
        const link = links.find(l => l.id === id);
        if (!link) throw fail(404, 'הקישור לא נמצא');
        if (link.revokedAt) return { link, already: true };
        Object.assign(link, { revokedAt: at.toISOString(), revokedBy: me.id, revokedByName: me.name ?? null });
        await writeLinks(q, links);
        await admAudit(q, me, 'live.revoke', link.id, { audience: link.audience, label: link.label ?? '' });
        return { link, already: false };
      });
      return { ok: true, already: out.already, link: linkOut(out.link, at) };
    },

    // הרשימה החיה עצמה, בלי כניסה: ?t=<המפתח>[&format=csv]. כל קישור לא תקף: אותו 404 ניטרלי.
    'GET /api/admissions/live': async ({ url, ip, res }) => {
      const reply = (status, html, headers = {}) => {
        if (!res || typeof res.writeHead !== 'function') throw fail(status, status === 404 ? 'הקישור אינו פעיל' : 'נא לנסות שוב מאוחר יותר');
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...headers });
        res.end(html);
        return { handled: true };
      };
      const who = String(ip || 'unknown');
      try {
        await guard().rate('adm-live', `admlive:${who}`, VIEW_RATE, { ip: who });
        await guard().gate('adm-live', [`admlivetok:${who}`], { ip: who });
      } catch (error) {
        if (error.status === 429) return reply(429, busyPage(), error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
        throw error;
      }
      const token = url?.searchParams?.get('t') ?? '';
      const at = now();
      const hash = TOKEN.test(token) ? sha256(token) : null;
      const link = hash ? (await allLinks()).find(l => l.hash === hash) ?? null : null;
      if (!link || linkState(link, at) !== 'active' || !Object.hasOwn(LIVE_AUDIENCES, link.audience)) {
        await guard().failed('adm-live', [[`admlivetok:${who}`, BAD_RULE]], { ip: who, reason: !token ? 'no-token' : !link ? 'bad-token' : linkState(link, at) });
        return reply(404, notFoundPage());
      }
      const settings = await admSettings(db);
      const rows = await liveRows(settings.season, link.audience);
      await db.tx(async q => {
        const links = await readLinks(q);
        const mine = links.find(l => l.id === link.id);
        if (!mine) return;
        mine.lastOpenedAt = at.toISOString();
        mine.openCount = (Number(mine.openCount) || 0) + 1;
        await writeLinks(q, links);
      });
      res?.setHeader?.('X-Robots-Tag', 'noindex, nofollow');
      if (url.searchParams.get('format') === 'csv') {
        const name = `מאושרים לשיבוץ - ${LIVE_AUDIENCES[link.audience].short} - ${dayOf(at)}.csv`;
        return { raw: Buffer.from(liveCsv({ link, rows }), 'utf8'), type: 'text/csv; charset=utf-8', filename: name, cache: 'no-store' };
      }
      return { raw: Buffer.from(livePage({ link, token, rows, season: seasonTitle(settings, settings.season), at }), 'utf8'), type: 'text/html; charset=utf-8', cache: 'no-store' };
    },
  };

  return { routes };
}
