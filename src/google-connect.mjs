// חיבור חשבון גוגל: `npm.cmd run google:connect -- hanhala` או `-- hanhalakvutza`
// נפתח דפדפן, בעל החשבון נכנס ומאשר, והטוקן נשמר ב־%LOCALAPPDATA%\RishumOss (מחוץ למאגר).
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ACCOUNTS, SCOPES, saveToken, tokenPath, localDir, createGmail } from './integrations/google.mjs';

const account = process.argv[2];
if (!ACCOUNTS[account]) {
  console.error(`בחר חשבון: ${Object.keys(ACCOUNTS).join(' / ')}`);
  process.exit(1);
}

// לקוח OAuth מסוג Desktop app. משתמשים בלקוח שכבר הוקם לאזור האישי.
// אפשר לקוח נפרד לכל חשבון: oauth-client-hanhalakvutza.json (למשל לקוח "חיצוני" עבור חשבון gmail.com,
// כי הלקוח של school.example מוגדר "פנימי לארגון" וחוסם חשבונות מחוצה לו).
const candidates = [
  process.env.RISHUM_GOOGLE_CLIENT,
  path.join(localDir(), `oauth-client-${account}.json`),
  path.join(localDir(), 'oauth-client.json'),
  path.join(process.env.LOCALAPPDATA ?? '', 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'KvutzaPortal', 'oauth-client.json'),
].filter(Boolean);
let client;
for (const file of candidates) {
  try { const json = JSON.parse(await readFile(file, 'utf8')); client = json.installed ?? json.web; if (client) break; } catch { /* next */ }
}
if (!client?.client_id) {
  console.error('לא נמצא קובץ לקוח OAuth. שמור אותו ב־' + path.join(localDir(), 'oauth-client.json'));
  process.exit(1);
}

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const stateToken = randomBytes(16).toString('hex');
const server = createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const redirect = `http://127.0.0.1:${server.address().port}`;
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '),
  access_type: 'offline', prompt: 'consent', login_hint: ACCOUNTS[account], state: stateToken,
  code_challenge: challenge, code_challenge_method: 'S256',
});

console.log(`פותח דפדפן לחיבור ${ACCOUNTS[account]}. אם הוא לא נפתח, העתק את הכתובת:\n${authUrl}\n`);
if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '""', `"${authUrl}"`], { shell: true, detached: true, stdio: 'ignore' }).unref();

const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 10 * 60_000);
  server.on('request', (req, res) => {
    const url = new URL(req.url, redirect);
    if (url.searchParams.get('state') !== stateToken) { res.writeHead(400); res.end('bad state'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8"><title>החשבון חובר</title><body style="font-family:system-ui;padding:40px">אפשר לסגור את החלון ולחזור למסוף.</body></html>');
    clearTimeout(timer);
    url.searchParams.get('code') ? resolve(url.searchParams.get('code')) : reject(new Error(url.searchParams.get('error') ?? 'no code'));
  });
});
server.close();

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret ?? '', code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }),
});
if (!res.ok) { console.error('החלפת הקוד נכשלה:', res.status); process.exit(1); }
const body = await res.json();
if (!body.refresh_token) { console.error('גוגל לא החזירה refresh token. נסה שוב.'); process.exit(1); }

const gmail = createGmail({ clientId: client.client_id, clientSecret: client.client_secret, refreshToken: body.refresh_token });
const profile = await gmail.profile();
if (profile.emailAddress?.toLowerCase() !== ACCOUNTS[account]) {
  console.error(`נכנסת לחשבון ${profile.emailAddress}, אבל ביקשת ${ACCOUNTS[account]}. הטוקן לא נשמר.`);
  process.exit(1);
}
await saveToken(account, { clientId: client.client_id, clientSecret: client.client_secret, refreshToken: body.refresh_token, email: profile.emailAddress, scopes: body.scope, connectedAt: new Date().toISOString() });
console.log(`החשבון ${profile.emailAddress} חובר (${profile.messagesTotal} הודעות). הטוקן נשמר ב־${tokenPath(account)}`);
