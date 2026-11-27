// העלאת החיבור השמור של חשבון גוגל להגדרות השרת ב־Heroku, בלי להציג אותו על המסך:
//   npm.cmd run google:push -- hanhala        (או: hanhalakvutza)
// מריצים אחרי `npm.cmd run google:connect -- <חשבון>`. השרת מופעל מחדש לבד ומתחיל להשתמש בחיבור החדש.
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { ACCOUNTS, tokenPath, canModify } from './integrations/google.mjs';

const account = process.argv[2];
const app = process.argv[3];
if (!app) { console.error('Usage: npm run google:push -- <account> <heroku-app>'); process.exit(1); }
if (!ACCOUNTS[account]) {
  console.error(`בחר חשבון: ${Object.keys(ACCOUNTS).join(' / ')}`);
  process.exit(1);
}
let token;
try { token = JSON.parse(await readFile(tokenPath(account), 'utf8')); }
catch { console.error(`לא נמצא חיבור שמור לחשבון ${ACCOUNTS[account]}. הרץ קודם: npm.cmd run google:connect -- ${account}`); process.exit(1); }
if (!token.refreshToken) { console.error('הקובץ השמור לא תקין. הרץ שוב את google:connect.'); process.exit(1); }

// המפתח של Heroku נלקח מהכניסה הקיימת במחשב (heroku login), ואינו מוצג
const auth = spawnSync(process.platform === 'win32' ? 'cmd' : 'heroku', process.platform === 'win32' ? ['/c', 'heroku.cmd', 'auth:token'] : ['auth:token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const key = String(auth.stdout ?? '').trim().split(/\s+/).pop();
if (auth.status !== 0 || !key) { console.error('לא הצלחנו לקרוא את הכניסה ל־Heroku. הרץ: heroku.cmd login'); process.exit(1); }

const name = `RISHUM_GOOGLE_${account.toUpperCase()}_JSON`;
const res = await fetch(`https://api.heroku.com/apps/${encodeURIComponent(app)}/config-vars`, {
  method: 'PATCH', signal: AbortSignal.timeout(30_000),
  headers: { Authorization: `Bearer ${key}`, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' },
  body: JSON.stringify({ [name]: JSON.stringify(token) }),
});
if (!res.ok) { console.error(`Heroku דחה את העדכון (${res.status}).`); process.exit(1); }
console.log(`החיבור של ${ACCOUNTS[account]} עודכן בשרת (${name}). השרת מופעל מחדש.`);
console.log(canModify(token) ? 'החיבור כולל הרשאה לסמן הודעות כנקראו ב־Gmail.' : 'שים לב: החיבור הזה לא כולל הרשאה לסמן הודעות כנקראו. הרץ שוב את google:connect ואשר את כל ההרשאות.');
