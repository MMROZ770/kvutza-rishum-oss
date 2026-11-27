// קריאת טבלאות מקובץ Excel (.xlsx) או CSV, בלי ספרייה חיצונית.
// קובץ xlsx הוא קובץ zip של קובצי XML: קוראים את התיקייה שבסוף הקובץ, פורסים כל קובץ (inflateRaw), ומפענחים את הגיליון.
import { inflateRawSync } from 'node:zlib';

const MAX_ENTRY = 60_000_000;            // הגנה מקובץ zip "מתפוצץ"

/** כל הקבצים בתוך zip: Map(שם -> פונקציה שמחזירה Buffer) */
export function unzip(buf) {
  const b = Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 66_000); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Object.assign(new Error('not a zip'), { code: 'BAD_FILE' });
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw Object.assign(new Error('bad zip directory'), { code: 'BAD_FILE' });
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const usize = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28), extraLen = b.readUInt16LE(p + 30), commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, () => {
      if (b.readUInt32LE(local) !== 0x04034b50) throw Object.assign(new Error('bad zip entry'), { code: 'BAD_FILE' });
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const data = b.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: Math.min(MAX_ENTRY, Math.max(usize, 1) * 2 + 1024) });
      throw Object.assign(new Error('unsupported zip compression'), { code: 'BAD_FILE' });
    });
  }
  return out;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? all));
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : null; };
/** הטקסט של רכיב שיכול להיות מחולק לכמה חלקים (<r><t>..</t></r>), בלי ההגייה (<rPh>) */
const textOf = xml => [...String(xml).replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map(m => unxml(m[1] ?? '')).join('');
const colIndex = ref => { let n = 0; for (const ch of String(ref).replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

// עיצובי מספר של תאריך: המובנים 14–22, 45–47, וכל עיצוב מותאם שיש בו יום/חודש/שנה (ולא רק שעה)
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
function dateStyles(stylesXml) {
  if (!stylesXml) return new Set();
  const custom = new Map([...stylesXml.matchAll(/<numFmt\b[^>]*>/g)].map(m => [Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') ?? '']));
  const isDate = id => BUILTIN_DATE.has(id) || (custom.has(id) && /[dy]|m{1,4}(?![^"]*")/i.test(custom.get(id).replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/^[hms:.\s]+$/i.test(custom.get(id)));
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
  const out = new Set();
  [...xfs.matchAll(/<xf\b[^>]*\/?>/g)].forEach((m, i) => { if (isDate(Number(attr(m[0], 'numFmtId')))) out.add(i); });
  return out;
}
const serialToIso = n => new Date(Date.UTC(1899, 11, 30) + Math.round(n * 86_400_000)).toISOString().slice(0, 10);
const numberText = n => (Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15))));

/**
 * הגיליונות בקובץ xlsx: [{ name, rows: [[...]] }] (רק הגיליון שביקשו נקרא במלואו).
 * תאים ריקים הם ''. תאריכים בעיצוב תאריך מוחזרים כ־YYYY-MM-DD.
 */
export function readXlsx(buf, { sheet = 0, maxRows = 10_000, maxCols = 80 } = {}) {
  const files = unzip(buf);
  const read = name => { const f = files.get(name); return f ? f().toString('utf8') : null; };
  const wb = read('xl/workbook.xml');
  if (!wb) throw Object.assign(new Error('not an xlsx workbook'), { code: 'BAD_FILE' });
  const rels = read('xl/_rels/workbook.xml.rels') ?? '';
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const sheets = [...wb.matchAll(/<sheet\b[^>]*\/?>/g)].map(m => ({ name: attr(m[0], 'name'), state: attr(m[0], 'state'), rid: attr(m[0], 'r:id') }))
    .map(s => { const t = target.get(s.rid) ?? ''; return { ...s, path: t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.?\//, '')}` }; });
  const visible = sheets.filter(s => s.state !== 'hidden' && s.state !== 'veryHidden');
  const chosen = (typeof sheet === 'number' ? visible[sheet] : visible.find(s => s.name === sheet)) ?? visible[0] ?? sheets[0];
  if (!chosen) throw Object.assign(new Error('no sheets'), { code: 'EMPTY' });
  const shared = [...(read('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map(m => textOf(m[1] ?? ''));
  const dates = dateStyles(read('xl/styles.xml'));
  const xml = read(chosen.path);
  if (xml == null) throw Object.assign(new Error('sheet missing'), { code: 'BAD_FILE' });
  const rows = [];
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const r = Number(attr(`<row${rm[1] ?? rm[3]}>`, 'r')) - 1 || rows.length;
    if (r >= maxRows) break;
    const cells = [];
    let next = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c${cm[1]}>`;
      const ref = attr(tag, 'r');
      const i = ref ? colIndex(ref) : next;
      next = i + 1;
      if (i >= maxCols) continue;
      const t = attr(tag, 't');
      const s = Number(attr(tag, 's') ?? -1);
      const inner = cm[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value = '';
      if (t === 's') value = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') value = textOf(inner);
      else if (t === 'str' || t === 'e') value = unxml(v ?? '');
      else if (t === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (t === 'd') value = String(v ?? '').slice(0, 10);
      else if (v != null && v !== '') { const n = Number(v); value = Number.isFinite(n) ? (dates.has(s) ? serialToIso(n) : numberText(n)) : unxml(v); }
      while (cells.length < i) cells.push('');
      cells[i] = String(value).trim();
    }
    while (rows.length < r) rows.push([]);
    rows[r] = cells;
  }
  return { sheets: visible.map(s => s.name), sheet: chosen.name, rows };
}

/** קובץ CSV (פסיק, נקודה־פסיק או טאב), כולל ערכים במירכאות עם שורות חדשות בתוכם. UTF-8, ואם לא: Windows-1255 (עברית). */
export function readCsv(buf, { maxRows = 10_000 } = {}) {
  let text = Buffer.from(buf).toString('utf8');
  if ((text.match(/�/g)?.length ?? 0) > 2) { try { text = new TextDecoder('windows-1255').decode(buf); } catch { /* נשאר UTF-8 */ } }
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); rows.push(row); row = []; cell = '';
      if (rows.length >= maxRows) break;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); rows.push(row); }
  return { rows };
}

/**
 * מהשורות הגולמיות לטבלה: שורת הכותרות היא השורה הראשונה שיש בה לפחות שני ערכים, והשורות הריקות לגמרי נשמטות.
 * lines: מספר השורה בקובץ המקורי לכל שורה (כדי שהמסך יאמר "שורה 7" כמו בגיליון).
 * @returns {{ headers: string[], rows: string[][], lines: number[] }}
 */
export function toTable(raw, { maxRows = 5000, maxCols = 60, maxCell = 500 } = {}) {
  const rows = raw.map(r => (r ?? []).map(v => String(v ?? '').trim().slice(0, maxCell)));
  const start = rows.findIndex(r => r.filter(Boolean).length >= 2);
  if (start < 0) return { headers: [], rows: [], lines: [] };
  const width = Math.min(maxCols, Math.max(...rows.slice(start).map(r => { let n = r.length; while (n && !r[n - 1]) n--; return n; })));
  const headers = Array.from({ length: width }, (_, i) => rows[start][i] || `עמודה ${i + 1}`);
  const kept = rows.map((r, i) => [r, i + 1]).slice(start + 1).filter(([r]) => r.some(Boolean)).slice(0, maxRows);
  return { headers, rows: kept.map(([r]) => Array.from({ length: width }, (_, i) => r[i] ?? '')), lines: kept.map(([, line]) => line) };
}
