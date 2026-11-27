// קבצים שמצרפים לשאלה לעוזר ה־AI: תמונות, PDF, קובצי טקסט ומסמכי Word.
// הקובץ נשלח למודל יחד עם השאלה ואינו נשמר במערכת: בהיסטוריית השיחה נשאר רק שמו.
import { inflateRawSync } from 'node:zlib';

const IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const TEXT = new Set(['text/plain', 'text/csv', 'text/markdown']);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_FILES = 6;
const MAX_TOTAL = 15_000_000;
const MAX_IMAGE = 4_500_000;
const fail = (status, message) => Object.assign(new Error(message), { status });

/** קובץ אחד מתוך ZIP (מסמך Word הוא ZIP של קובצי XML) */
export function unzipEntry(buffer, wanted) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  let at = buffer.readUInt32LE(eocd + 16);
  const count = buffer.readUInt16LE(eocd + 10);
  for (let i = 0; i < count && at + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30);
    const comment = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    if (name === wanted) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      return method === 0 ? data : method === 8 ? inflateRawSync(data, { maxOutputLength: 20_000_000 }) : null;
    }
    at += 46 + nameLength + extra + comment;
  }
  return null;
}

/** הטקסט של מסמך Word, פסקה בכל שורה */
export function docxText(buffer) {
  const xml = unzipEntry(buffer, 'word/document.xml');
  if (!xml) return null;
  return xml.toString('utf8')
    .replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<w:br\b[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * הופך את הקבצים שצורפו לחלקי הודעה למודל.
 * @param {unknown} list [{ name, dataUrl }]
 * @returns {{ blocks: object[], names: string[] }}
 */
export function attachmentBlocks(list) {
  const items = Array.isArray(list) ? list : [];
  if (items.length > MAX_FILES) throw fail(400, `אפשר לצרף עד ${MAX_FILES} קבצים לשאלה אחת`);
  const blocks = [];
  const names = [];
  let total = 0;
  for (const item of items) {
    const name = String(item?.name ?? 'קובץ').replace(/[\r\n"<>]/g, ' ').slice(0, 120);
    const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(item?.dataUrl ?? ''));
    if (!m) throw fail(400, `הקובץ "${name}" לא נקרא`);
    const mime = m[1].toLowerCase();
    const size = Math.floor(m[2].length * 0.75);
    total += size;
    if (total > MAX_TOTAL) throw fail(413, 'הקבצים המצורפים גדולים מדי (עד 15MB בסך הכל)');
    if (IMAGE.has(mime)) {
      if (size > MAX_IMAGE) throw fail(413, `התמונה "${name}" גדולה מדי`);
      blocks.push({ type: 'text', text: `תמונה מצורפת: ${name}` }, { type: 'image', source: { type: 'base64', media_type: mime, data: m[2] } });
    } else if (mime === 'application/pdf') {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: m[2] }, title: name });
    } else if (TEXT.has(mime) || mime === DOCX) {
      const bytes = Buffer.from(m[2], 'base64');
      const text = mime === DOCX ? docxText(bytes) : bytes.toString('utf8');
      if (text == null) throw fail(400, `לא הצלחנו לקרוא את המסמך "${name}"`);
      blocks.push({ type: 'text', text: `<file name="${name}">\n${text.slice(0, 300_000)}\n</file>` });
    } else throw fail(400, `סוג הקובץ של "${name}" לא נתמך. אפשר לצרף תמונה, PDF, קובץ טקסט או מסמך Word.`);
    names.push(name);
  }
  return { blocks, names };
}
