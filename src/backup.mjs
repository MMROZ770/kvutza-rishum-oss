// גיבוי שבועי (בליל שבת) מחוץ ל־Heroku: עותק של טבלאות המערכת (סכמת rishum) כקובץ JSON דחוס, ל־Google Drive של hanhala@school.example.
// שדות שמוצפנים במסד (הערות פנימיות, מסמכים פנימיים, סודות) נשארים מוצפנים גם בקובץ. הקובץ נוצר עם ההרשאה drive.file,
// כלומר בתיקייה של המערכת בלבד. נשמרים שמונת הגיבויים האחרונים; ישנים יותר נמחקים.
import { createGzip } from 'node:zlib';
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { loadToken } from './integrations/google.mjs';
import { createGoogleApi } from './sheets.mjs';
import { localDate } from './schedule.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const SKIP = new Set(['change_log', 'schema_migrations', 'sessions', 'login_codes', 'portal_preview_tokens']);     // זמניים או רגישים בלי ערך לשחזור
const KEEP = 8;

export function backupJob({ db, tokenOf = loadToken, api = token => createGoogleApi(token), fetchImpl = fetch, now = () => new Date() }) {
  /**
   * הגיבוי נבנה טבלה אחרי טבלה ובמנות של 250 שורות, ונדחס תוך כדי (gzip בזרימה), כדי שלא יעבור את הזיכרון של השרת
   * (בפעם הראשונה, כשהכל נבנה בבת אחת בזיכרון, Heroku דיווח על חריגה). קבצים בינאריים (תמונות) נשמרים כ־base64.
   */
  async function dumpGz() {
    const tables = (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'rishum' AND table_type = 'BASE TABLE' ORDER BY table_name")).rows.map(r => r.table_name).filter(t => !SKIP.has(t));
    const gz = createGzip({ level: 6 });
    const chunks = [];
    gz.on('data', c => chunks.push(c));
    const done = new Promise((resolve, reject) => { gz.on('end', resolve); gz.on('error', reject); });
    const write = text => new Promise(resolve => { if (gz.write(text)) resolve(); else gz.once('drain', resolve); });
    let rows = 0;
    await write(`{"createdAt":${JSON.stringify(now().toISOString())},"schema":"rishum","tables":{`);
    for (const [n, t] of tables.entries()) {
      await write(`${n ? ',' : ''}${JSON.stringify(t)}:[`);
      for (let offset = 0, first = true; ; offset += 250) {
        const page = (await db.query(`SELECT * FROM rishum."${t.replace(/"/g, '')}" ORDER BY ctid LIMIT 250 OFFSET ${offset}`)).rows;
        for (const row of page) {
          for (const [k, v] of Object.entries(row)) if (Buffer.isBuffer(v)) row[k] = v.toString('base64');
          await write(`${first ? '' : ','}${JSON.stringify(row)}`);
          first = false;
        }
        rows += page.length;
        if (page.length < 250) break;
      }
      await write(']');
    }
    await write('}}');
    gz.end();
    await done;
    return { body: Buffer.concat(chunks), tables: tables.length, rows };
  }

  /** גיבוי אחד עכשיו. מחזיר את שם הקובץ, הגודל ומספר הטבלאות. */
  async function run() {
    const token = await tokenOf('hanhala');
    if (!token) throw fail(409, 'חשבון Google של ההנהלה עדיין לא חובר');
    const call = api(token);
    const { body, tables, rows } = await dumpGz();
    const name = `rishum-backup-${localDate(now())}.json.gz`;
    // תיקייה אחת לגיבויים (נוצרת בפעם הראשונה)
    let folder = (await getSetting(db, 'backup_folder', null))?.id ?? null;
    if (!folder) {
      const f = await call('POST', 'https://www.googleapis.com/drive/v3/files?fields=id', { name: 'גיבויים של מערכת הרישום', mimeType: 'application/vnd.google-apps.folder' });
      folder = f.id;
      await db.query("INSERT INTO settings (key, value) VALUES ('backup_folder', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ id: folder })]);
    }
    // העלאה בשני חלקים: פרטי הקובץ ותוכן הקובץ (multipart)
    const boundary = `rishum${Date.now()}`;
    const meta = JSON.stringify({ name, parents: [folder], mimeType: 'application/gzip' });
    const multipart = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`), body, Buffer.from(`\r\n--${boundary}--`)]);
    const access = await call.token?.() ?? null;
    const res = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size', { method: 'POST', body: multipart,
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}`, ...(access ? { Authorization: `Bearer ${access}` } : {}) }, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw fail(502, `Google Drive דחתה את הגיבוי (${res.status})`);
    const file = await res.json();
    // שומרים רק את שמונת האחרונים
    const list = await call('GET', `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folder}' in parents and trashed = false`)}&orderBy=createdTime desc&fields=files(id,name)&pageSize=50`);
    for (const old of (list.files ?? []).slice(KEEP)) await call('DELETE', `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(old.id)}`).catch(() => {});
    const info = { at: now().toISOString(), name, bytes: body.length, tables, rows, fileId: file.id };
    await db.query("INSERT INTO settings (key, value) VALUES ('backup_last', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(info)]);
    return info;
  }

  const routes = {
    'GET /api/backup': async ({ me }) => {
      if (!me || !can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      return { last: await getSetting(db, 'backup_last', null), error: await getSetting(db, 'backup_error', null) };
    },
    'POST /api/backup/run': async ({ me }) => {
      if (!me || me.role !== 'admin') throw fail(403, 'רק אדמין מפעיל גיבוי');
      const info = await run();
      await audit(db, { userId: me.id, action: 'backup.drive', entity: 'settings', after: { name: info.name, bytes: info.bytes } });
      return info;
    },
  };

  /** פעם בשבוע, בליל שבת אחרי 2:00 (שעון ניו יורק): המשתמש ביקש שכל הבדיקות והגיבויים השבועיים ירוצו בשבת, כשאף אחד לא עובד במערכת */
  function start() {
    const timer = setInterval(async () => {
      try {
        const d = now();
        const ny = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(d);
        const day = ny.find(p => p.type === 'weekday')?.value, hour = Number(ny.find(p => p.type === 'hour')?.value);
        if (day !== 'Sat' || hour < 2) return;
        const last = await getSetting(db, 'backup_last', null);
        if (last?.at && Date.now() - Date.parse(last.at) < 5 * 86_400_000) return;
        await run();
        await db.query("DELETE FROM settings WHERE key = 'backup_error'");
      } catch (error) {
        console.error('backup', error.message);
        await db.query("INSERT INTO settings (key, value) VALUES ('backup_error', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ at: new Date().toISOString(), message: error.message })]).catch(() => {});
      }
    }, 15 * 60_000);
    timer.unref?.();
  }
  return { routes, run, start, dumpGz };
}
