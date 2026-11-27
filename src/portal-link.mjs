// חיבור האזור האישי למערכת הרישום: הכתובת והמפתח המשותף, בלי להציג את המפתח על המסך ובלי לשמור אותו בקובץ.
//   npm.cmd run portal:link                  חיבור: אם אין מפתח הוא נוצר כאן (אקראי), ונשמר בהגדרות השרת של שתי המערכות
//   npm.cmd run portal:link -- --rotate      החלפת מפתח, צעד ראשון: מפתח חדש מתקבל כאן לצד הקיים, והאזור האישי עובר אליו
//   npm.cmd run portal:link -- --finish      החלפת מפתח, צעד שני: המפתח הישן מפסיק להתקבל
// בין שני הצעדים שתי המערכות עובדות עם שני המפתחות (RISHUM_PORTAL_TOKEN ו־RISHUM_PORTAL_TOKEN_NEXT, ראו src/integration.mjs),
// כך שאין רגע שבו האזור האישי מנותק. המפתח פותח רק את הממשק של האזור האישי (/api/v1/portal).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const good = key => typeof key === 'string' && key.length >= 32;

/**
 * מה שהכלי עושה, בלי הרשת עצמה (כדי שאפשר לבדוק אותו): heroku(app, method, body) קורא או מעדכן את הגדרות השרת של אפליקציה,
 * accepted(key) מחכה עד שמערכת הרישום עונה למפתח, say מדפיס שורה. המפתח עצמו לא מודפס לעולם.
 * @param {{ mode?: 'connect'|'rotate'|'finish', heroku: Function, accepted?: Function, say?: Function, newKey?: Function,
 *   rishumApp: string, portalApp: string, rishumUrl: string }} options
 */
export async function link({ mode = 'connect', heroku, accepted = async () => {}, say = console.log, newKey = () => `rsp_${randomBytes(36).toString('base64url')}`, rishumApp, portalApp, rishumUrl }) {
  const rishum = await heroku(rishumApp, 'GET');
  const current = rishum.RISHUM_PORTAL_TOKEN, next = rishum.RISHUM_PORTAL_TOKEN_NEXT;
  if (mode === 'connect') {
    let token = current;
    if (!good(token)) {
      token = newKey();
      await heroku(rishumApp, 'PATCH', { RISHUM_PORTAL_TOKEN: token });
      say(`נוצר מפתח לאזור האישי ונשמר ב־${rishumApp} (RISHUM_PORTAL_TOKEN). השרת מופעל מחדש.`);
      await accepted(token);
    } else say(`המפתח כבר קיים ב־${rishumApp}.`);
    await heroku(portalApp, 'PATCH', { RISHUM_URL: rishumUrl, RISHUM_TOKEN: token });
    say(`${portalApp}: RISHUM_URL ו־RISHUM_TOKEN עודכנו. השרת מופעל מחדש.`);
    return 'connected';
  }
  if (mode === 'rotate') {
    if (!good(current)) throw new Error('אין מפתח להחליף. קודם מחברים: npm.cmd run portal:link');
    // צעד שהופסק באמצע ממשיך עם אותו מפתח חדש, ולא יוצר שלישי
    const token = good(next) ? next : newKey();
    if (!good(next)) {
      await heroku(rishumApp, 'PATCH', { RISHUM_PORTAL_TOKEN_NEXT: token });
      say(`מפתח חדש נשמר ב־${rishumApp} לצד הקיים (RISHUM_PORTAL_TOKEN_NEXT). השרת מופעל מחדש; מחכים שיענה למפתח החדש.`);
    } else say(`מפתח חדש כבר ממתין ב־${rishumApp}; ממשיכים איתו.`);
    await accepted(token);
    await heroku(portalApp, 'PATCH', { RISHUM_TOKEN: token });
    say(`${portalApp} עבר למפתח החדש ומופעל מחדש. אחרי שהוא עלה (‎/healthz‎ עונה ok): npm.cmd run portal:link -- --finish`);
    return 'staged';
  }
  if (mode === 'finish') {
    if (!good(next)) throw new Error('אין מפתח חדש שממתין. קודם: npm.cmd run portal:link -- --rotate');
    const portal = await heroku(portalApp, 'GET');
    if (portal.RISHUM_TOKEN !== next) throw new Error(`${portalApp} עדיין לא עובד עם המפתח החדש. קודם: npm.cmd run portal:link -- --rotate`);
    await heroku(rishumApp, 'PATCH', { RISHUM_PORTAL_TOKEN: next, RISHUM_PORTAL_TOKEN_NEXT: null });
    say(`${rishumApp}: המפתח החדש הוא המפתח היחיד עכשיו, והישן לא מתקבל יותר. השרת מופעל מחדש.`);
    return 'finished';
  }
  throw new Error('האפשרויות: בלי כלום (חיבור), --rotate, --finish');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const mode = args.includes('--finish') ? 'finish' : args.includes('--rotate') ? 'rotate' : args.length ? null : 'connect';
  if (!mode) { console.error('האפשרויות: בלי כלום (חיבור), --rotate, --finish'); process.exit(1); }
  const { RISHUM_APP: rishumApp, PORTAL_APP: portalApp, RISHUM_PUBLIC_URL: rishumUrl } = process.env;
  if (!rishumApp || !portalApp || !rishumUrl) {
    console.error('Set RISHUM_APP, PORTAL_APP, and RISHUM_PUBLIC_URL.');
    process.exit(1);
  }

  // המפתח של Heroku נלקח מהכניסה הקיימת במחשב (heroku login), ואינו מוצג
  const auth = spawnSync(process.platform === 'win32' ? 'cmd' : 'heroku', process.platform === 'win32' ? ['/c', 'heroku.cmd', 'auth:token'] : ['auth:token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const herokuKey = String(auth.stdout ?? '').trim().split(/\s+/).pop();
  if (auth.status !== 0 || !herokuKey) { console.error('לא הצלחנו לקרוא את הכניסה ל־Heroku. הרץ: heroku.cmd login'); process.exit(1); }

  const heroku = async (app, method, body) => {
    const res = await fetch(`https://api.heroku.com/apps/${encodeURIComponent(app)}/config-vars`, { method, signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${herokuKey}`, Accept: 'application/vnd.heroku+json; version=3', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw new Error(`Heroku דחה את הבקשה עבור ${app} (${res.status}).`);
    return res.json();
  };
  /** מחכים (עד שלוש דקות) שמערכת הרישום תעלה מחדש ותענה למפתח: רק אז מעבירים אליו את האזור האישי */
  const accepted = async token => {
    for (let i = 0; i < 36; i++) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      const res = await fetch(`${rishumUrl}/api/v1/portal/config`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000), redirect: 'error' }).catch(() => null);
      if (res?.ok) return;
    }
    throw new Error('מערכת הרישום עוד לא עונה למפתח החדש. האזור האישי לא שונה. אפשר להריץ שוב בעוד כמה דקות.');
  };
  try { await link({ mode, heroku, accepted, rishumApp, portalApp, rishumUrl }); }
  catch (error) { console.error(error.message); process.exit(1); }
}
