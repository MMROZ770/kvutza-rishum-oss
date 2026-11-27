// חיבור לשני חשבונות הגוגל של הישיבה: hanhala@school.example ו־admissions@school.example.
// הכניסה עצמה נעשית בדפדפן, על ידי בעל החשבון (סקריפט google-connect.mjs).
// הטוקן נשמר מחוץ למאגר. בייצור הוא יעבור להגדרות השרת.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { plainTextHtml } from '../../public/mail-html.mjs';

export const ACCOUNTS = {
  hanhala: process.env.RISHUM_GOOGLE_OFFICE_EMAIL || 'hanhala@school.example',
  hanhalakvutza: process.env.RISHUM_GOOGLE_ADMISSIONS_EMAIL || 'admissions@school.example',
};
// קריאה, שליחה, ניסוח טיוטות, ושינוי תוויות (כדי לסמן הודעה כנקראה גם ב־Gmail). בלי מחיקה.
export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  // Google Sheets export: only files that the system itself created (nothing else in the account's Drive)
  'https://www.googleapis.com/auth/drive.file',
];
/** האם החיבור של החשבון כולל הרשאה לשנות תוויות (חיבור שנעשה לפני שההרשאה נוספה לא כולל אותה) */
export const canModify = token => /gmail\.modify|mail\.google\.com/.test(String(token?.scopes ?? ''));

export const localDir = () => path.join(process.env.LOCALAPPDATA ?? path.join(process.env.HOME ?? '.', '.local'), 'RishumOss');
export const tokenPath = account => path.join(localDir(), `google-${account}.json`);

export async function loadToken(account) {
  const fromEnv = process.env[`RISHUM_GOOGLE_${account.toUpperCase()}_JSON`];
  if (fromEnv) return JSON.parse(fromEnv);
  try { return JSON.parse(await readFile(tokenPath(account), 'utf8')); } catch { return null; }
}

export async function saveToken(account, token) {
  await mkdir(localDir(), { recursive: true });
  await writeFile(tokenPath(account), JSON.stringify(token), { encoding: 'utf8', mode: 0o600 });
}

export function createGmail({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  let access = null;
  async function token() {
    if (access && access.expires > Date.now() + 60_000) return access.value;
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Google token refresh failed (${res.status}). Reconnect the account.`);
    const body = await res.json();
    access = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    return access.value;
  }
  async function call(method, pathname, body) {
    const res = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/${pathname}`, {
      method, signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw Object.assign(new Error(`Gmail API ${res.status}`), { gmailStatus: res.status });
    const raw = await res.text();          // מחיקה מחזירה תשובה ריקה
    return raw ? JSON.parse(raw) : {};
  }
  return {
    call,
    profile: () => call('GET', 'profile'),
    /** שליחת מייל פשוט (טקסט). html: גרסה מעוצבת לצד הטקסט (למשל קישור לחיוג), לא חובה. */
    sendText: async ({ to, subject, text, from, cc = [], bcc = [], html = null, attachments = [], replyTo = null }) => {
      const raw = mime({ to, subject, text, from, cc, bcc, html, attachments, replyTo });
      return call('POST', 'messages/send', { raw });
    },
    list: (q, pageToken) => call('GET', `messages?${new URLSearchParams({ q, maxResults: '100', ...(pageToken ? { pageToken } : {}) })}`),
    get: id => call('GET', `messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Bcc&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=In-Reply-To&metadataHeaders=References`),
  };
}

/**
 * attachments: [{ name, mime, bytes }] (למשל סיכום נוכחות כקובץ PDF). עם קבצים ההודעה היא multipart/mixed.
 * round 22: always multipart/alternative. Without html (a plain-text mail: reminders, codes, messages, the bot) the HTML part is
 * the same text, escaped, right to left (public/mail-html.mjs); the text part stays exactly as it was. A caller's own html is kept as it is.
 */
export function mime({ to, subject, text, from, cc = [], bcc = [], html: given = null, attachments = [], replyTo = null }) {
  const html = given || plainTextHtml(text);          // (an empty html is no HTML part: the text's own part is made instead)
  const enc = s => `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
  const head = [
    ...(from ? [`From: ${from}`] : []),
    // round 12: the parents' summaries go out from their own mailbox, and a parent's reply reaches the office
    ...(replyTo ? [`Reply-To: ${String(replyTo).replace(/[\r\n]/g, '')}`] : []),
    ...(to ? [`To: ${to}`] : []),
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.join(', ')}`] : []),
    `Subject: ${enc(subject)}`,
    'MIME-Version: 1.0',
  ];
  if (attachments.length) {
    const mixed = `mix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const alt = `alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const b64 = buf => buf.toString('base64').replace(/(.{76})/g, '$1\r\n');
    const textPart = (type, body) => [`--${alt}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', b64(Buffer.from(body, 'utf8'))];
    const lines = [...head, `Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '', ...textPart('text/plain', text), ...textPart('text/html', html), `--${alt}--`];
    for (const a of attachments) {
      const name = enc(String(a.name ?? 'file').replace(/[\r\n"]/g, ' '));
      lines.push(`--${mixed}`, `Content-Type: ${String(a.mime ?? 'application/octet-stream').replace(/[\r\n]/g, '')}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', b64(Buffer.from(a.bytes)));
    }
    lines.push(`--${mixed}--`);
    return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
  }
  const boundary = `alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  const part = (type, body) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', Buffer.from(body, 'utf8').toString('base64')];
  return Buffer.from([...head, `Content-Type: multipart/alternative; boundary="${boundary}"`, '', ...part('text/plain', text), ...part('text/html', html), `--${boundary}--`].join('\r\n'), 'utf8').toString('base64url');
}
