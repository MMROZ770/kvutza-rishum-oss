// ייבוא תמונות התלמידים מדעתא (קריאה בלבד), עם הקטנה: תמונה מלאה (עד 900 פיקסלים) ותמונה קטנה לרשימות (200×200).
// הרצה מקומית: node src/import-photos.mjs [--force]
// דרוש DATABASE_URL, ומפתח דעתא ב־DAATA_API_KEY או בכספת של Windows דרך DAATA_KEYRING_PACKAGE.
// הספרייה sharp מותקנת רק לפיתוח (devDependency), ולכן הסקריפט רץ מהמחשב ולא מהשרת.
import { createRequire } from 'node:module';
import { openPostgres } from './db.mjs';

const ENDPOINT = 'https://daata-mcp.evant-mcp.workers.dev/mcp';
const force = process.argv.includes('--force');

let apiKey = process.env.DAATA_API_KEY;
if (!apiKey && process.env.DAATA_KEYRING_PACKAGE) {
  const { Entry } = createRequire(process.env.DAATA_KEYRING_PACKAGE)('@napi-rs/keyring');
  apiKey = new Entry('codex-daata-mcp', 'mcp-access').getPassword();
}
if (!apiKey) throw new Error('מפתח דעתא חסר');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const { default: sharp } = await import('sharp');

async function photoLink(studentId) {
  const res = await fetch(ENDPOINT, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(40_000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-API-Key': apiKey },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'daata_get_profile_photo', arguments: { bochur_id: studentId, include_preview: false, expires_in: 180 } } }) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.text();
  const env = JSON.parse(res.headers.get('content-type')?.includes('text/event-stream') ? raw.split('\n').find(l => l.startsWith('data: '))?.slice(6) : raw);
  if (env.error || env.result?.isError) throw new Error('source error');
  return JSON.parse(env.result.content.find(c => c.type === 'text').text);
}

const db = await openPostgres(process.env.DATABASE_URL);
const stats = { done: 0, none: 0, skipped: 0, failed: 0 };
try {
  const students = (await db.query(`SELECT s.id, EXISTS (SELECT 1 FROM student_photos p WHERE p.student_id = s.id) AS has
    FROM students s WHERE s.daata_id IS NOT NULL AND s.photo_url IS NOT NULL ORDER BY s.id`)).rows;
  const queue = students.filter(s => force || !s.has);
  stats.skipped = students.length - queue.length;
  console.log(`תלמידים עם תמונה בדעתא: ${students.length} · לייבוא עכשיו: ${queue.length}`);
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const s = queue[next++];
      try {
        const info = await photoLink(s.id);
        if (!info.has_photo || !info.download_url) { stats.none++; continue; }
        if (new URL(info.download_url).host !== 'app.daatasys.com') throw new Error('unexpected host');      // מורידים רק מהשרת של דעתא
        const file = await fetch(info.download_url, { signal: AbortSignal.timeout(60_000) });
        if (!file.ok) throw new Error(`download ${file.status}`);
        const original = Buffer.from(await file.arrayBuffer());
        if (original.length > 25_000_000) throw new Error('too large');
        const base = sharp(original, { failOn: 'none' }).rotate();                                             // rotate: לפי כיוון הצילום שבקובץ
        const full = await base.clone().resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
        const thumb = await base.clone().resize({ width: 200, height: 200, fit: 'cover', position: 'attention' }).jpeg({ quality: 80 }).toBuffer();
        await db.query(`INSERT INTO student_photos (student_id, mime, bytes, thumb, updated_by) VALUES ($1,'image/jpeg',$2,$3,'import:daata')
          ON CONFLICT (student_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, thumb = EXCLUDED.thumb, updated_at = now(), updated_by = EXCLUDED.updated_by`, [s.id, full, thumb]);
        stats.done++;
        if (stats.done % 50 === 0) console.log(`  ${stats.done} תמונות...`);
      } catch (error) {
        stats.failed++;
        if (stats.failed <= 5) console.log(`  נכשל (${String(error.message).slice(0, 60)})`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await db.query("INSERT INTO audit_log (user_id, action, entity, after) VALUES ('import:daata', 'import.photos', 'student_photos', $1)", [JSON.stringify(stats)]);
  console.log(`יובאו: ${stats.done} · בלי תמונה: ${stats.none} · כבר קיימות: ${stats.skipped} · נכשלו: ${stats.failed}`);
} finally {
  await db.close();
}
