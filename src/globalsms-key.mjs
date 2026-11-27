// שמירת מפתח ה־API של GlobalSMS בהגדרות השרת ב־Heroku:   npm.cmd run sms:key
// מדביקים את המפתח (הוא לא מוצג על המסך). קודם בודקים אותו מול הספק, ושומרים רק אם הוא תקין. השרת מופעל מחדש לבד.
import { spawnSync } from 'node:child_process';
import { createGlobalSms } from './integrations/globalsms.mjs';

const app = process.argv[2];
if (!app) { console.error('Usage: npm run sms:key -- <heroku-app>'); process.exit(1); }

function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error('צריך להריץ במסוף'));
    process.stdout.write(prompt);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let value = '';
    const done = () => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { done(); return resolve(value.trim()); }
        if (ch === '\u0003') { done(); process.exit(130); }
        if (ch === '\u0008' || ch === '\u007f') { if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); } continue; }
        if (ch >= ' ') { value += ch; process.stdout.write('*'); }
      }
    };
    stdin.on('data', onData);
  });
}

const apiKey = await askHidden('הדבק את מפתח ה־API של GlobalSMS ולחץ Enter: ');
if (!apiKey) { console.error('לא הוזן מפתח. דבר לא נשמר.'); process.exit(1); }

try {
  const balance = await createGlobalSms({ apiKey }).balance();
  console.log(`המפתח תקין. יתרה בחשבון: ${balance} הודעות.`);
} catch (error) { console.error(`המפתח לא נשמר: ${error.message}`); process.exit(1); }

// המפתח של Heroku נלקח מהכניסה הקיימת במחשב (heroku login), ואינו מוצג
const auth = spawnSync(process.platform === 'win32' ? 'cmd' : 'heroku', process.platform === 'win32' ? ['/c', 'heroku.cmd', 'auth:token'] : ['auth:token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const herokuKey = String(auth.stdout ?? '').trim().split(/\s+/).pop();
if (auth.status !== 0 || !herokuKey) { console.error('לא הצלחנו לקרוא את הכניסה ל־Heroku. הרץ: heroku.cmd login'); process.exit(1); }

const res = await fetch(`https://api.heroku.com/apps/${encodeURIComponent(app)}/config-vars`, {
  method: 'PATCH', signal: AbortSignal.timeout(30_000),
  headers: { Authorization: `Bearer ${herokuKey}`, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' },
  body: JSON.stringify({ GLOBALSMS_API_KEY: apiKey }),
});
if (!res.ok) { console.error(`Heroku דחה את העדכון (${res.status}). המפתח לא נשמר.`); process.exit(1); }
console.log('המפתח נשמר בשרת (GLOBALSMS_API_KEY). השרת מופעל מחדש, ותוך דקה הסמס לישראל פעיל. אפשר לסגור את הלשונית.');
