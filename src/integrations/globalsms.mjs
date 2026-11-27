// שליחת SMS למספרים ישראליים דרך GlobalSMS, בשם השולח המאומת של הישיבה.
// הכתובת הרגילה של הספק (api.itnewsletter.co.il) מקבלת בקשות רק מכתובות IP שאושרו אצלו. לשרת ב־Heroku אין כתובת קבועה,
// ולכן הספק פתח לחשבון את הכתובת sapi.itnewsletter.co.il, שמקבלת בקשות מכל כתובת (המפתח הוא ההגנה).
// שרת מתווך (CONNECT) נשאר אפשרי, רק אם הוגדר במפורש.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export const DEFAULT_HOST = 'sapi.itnewsletter.co.il';
const SEND_PATH = '/api/restApiSms/sendSmsToRecipients';
const BALANCE_PATH = '/api/restApiSms/getBalance';

export class GlobalSmsError extends Error {
  constructor(message, { status, uncertain = false } = {}) { super(message); this.status = status; this.uncertain = uncertain; }
}

/** מספר ישראלי בפורמט מקומי (05XXXXXXXX), כפי שהספק מצפה. מקבל +9725..., 9725... או 05... */
export function israeliLocal(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  const local = digits.startsWith('972') ? `0${digits.slice(3)}` : digits;
  return /^0[2-9]\d{7,8}$/.test(local) ? local : null;
}

/**
 * פענוח תשובת הספק. הכתובת בלי הגבלת IP עונה ב־JSON: { success, result, resultJSON, errDesc }.
 * הכתובת הישנה עונה בטקסט: מספר (הצלחה) או קוד שגיאה כמו "e 1". מחזיר { ok, value?, error? }.
 */
export function parseReply(raw) {
  const text = String(raw ?? '').trim();
  const numeric = v => /^-?\d+(\.\d+)?$/.test(String(v ?? '').trim().replace(/^"|"$/g, ''));
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      if (j.success !== true) return { ok: false, error: String(j.errDesc || j.message || 'error').trim() };
      const n = [j.result, j.balance, j.resultJSON].find(numeric);
      return { ok: true, value: n === undefined ? null : Number(String(n).trim().replace(/^"|"$/g, '')) };
    } catch { /* ממשיכים כטקסט */ }
  }
  const plain = text.replace(/^"|"$/g, '');
  return numeric(plain) ? { ok: true, value: Number(plain) } : { ok: false, error: plain };
}

/** בקשת HTTPS, ישירות או דרך שרת מתווך (CONNECT). מחזיר { status, body }. */
function request({ method, path, body, proxyUrl, host: HOST = DEFAULT_HOST, timeoutMs = 25_000 }) {
  return new Promise((resolve, reject) => {
    const headers = { Accept: 'application/json, text/plain', ...(body ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) } : {}) };
    const finish = req => {
      req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
      req.on('response', res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(body);
    };
    if (!proxyUrl) return finish(https.request({ host: HOST, path, method, headers }));
    const proxy = new URL(proxyUrl);
    const auth = proxy.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {};
    const connect = (proxy.protocol === 'https:' ? https : http).request({ host: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), method: 'CONNECT', path: `${HOST}:443`, headers: { Host: `${HOST}:443`, ...auth } });
    connect.setTimeout(timeoutMs, () => connect.destroy(new Error('proxy timeout')));
    connect.on('error', reject);
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); return reject(new Error(`proxy refused the connection (${res.statusCode})`)); }
      const secure = tls.connect({ socket, servername: HOST });
      secure.on('error', reject);
      finish(https.request({ host: HOST, path, method, headers, createConnection: () => secure }));
    });
    connect.end();
  });
}

/**
 * @param {{ apiKey: string, sender?: string, proxyUrl?: string, host?: string, requestImpl?: typeof request }} options
 */
export function createGlobalSms({ apiKey, sender = 'KVUTZA770', proxyUrl, host = DEFAULT_HOST, requestImpl = request }) {
  if (!apiKey) throw new Error('GLOBALSMS_API_KEY is not configured');
  const explain = (status, text) => {
    if (status === 401 || status === 403) return host === DEFAULT_HOST ? `ספק הסמס הישראלי חסם את הבקשה (${status}). כדאי לבדוק מולו שהגישה בלי IP קבוע פתוחה לחשבון.` : 'ספק הסמס הישראלי חסם את הבקשה: כתובת ה־IP של השרת לא אושרה אצלו';
    if (/invalid login|^e\s*1$/i.test(text)) return 'מפתח ה־API של ספק הסמס הישראלי לא תקין';
    return `ספק הסמס הישראלי החזיר שגיאה (${status}): ${text.slice(0, 80)}`;
  };
  return {
    sender,
    host,
    viaProxy: !!proxyUrl,
    /** שליחת הודעה אחת למספר ישראלי. המפתח נשלח בגוף הבקשה, לא בכתובת. */
    async sendSms(phone, message) {
      const local = israeliLocal(phone);
      if (!local) throw new GlobalSmsError('מספר ישראלי לא תקין');
      let res;
      try {
        res = await requestImpl({ method: 'POST', path: SEND_PATH, proxyUrl, host,
          body: JSON.stringify({ ApiKey: apiKey, txtOriginator: sender, destinations: local, txtSMSmessage: String(message), dteToDeliver: '', txtAddInf: 'rishum' }) });
      } catch (error) {
        // הבקשה אולי יצאה ואולי לא: אסור לשלוח שוב אוטומטית
        throw new GlobalSmsError(`ספק הסמס הישראלי לא זמין: ${error.message}`, { uncertain: true });
      }
      // הצלחה: מספר ההודעות שנשלחו (חיובי). בתשובת JSON עם success בלי מספר, ההודעה נשלחה. כל דבר אחר הוא שגיאה של הספק.
      const r = parseReply(res.body);
      if (res.status !== 200 || !r.ok || (r.value !== null && r.value < 1)) throw new GlobalSmsError(explain(res.status, r.ok ? String(r.value) : r.error), { status: res.status });
      return { ok: true, provider: 'globalsms', count: r.value ?? 1 };
    },
    /** יתרת ההודעות בחשבון. משמש גם לבדיקת החיבור (מפתח תקין וכתובת IP מאושרת). */
    async balance() {
      const res = await requestImpl({ method: 'GET', path: `${BALANCE_PATH}?ApiKey=${encodeURIComponent(apiKey)}`, proxyUrl, host });
      const r = parseReply(res.body);
      if (res.status !== 200 || !r.ok || r.value === null) throw new GlobalSmsError(explain(res.status, r.ok ? 'no balance' : r.error), { status: res.status });
      return r.value;
    },
  };
}
