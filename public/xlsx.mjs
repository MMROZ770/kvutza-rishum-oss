// ייצוא לקובץ אקסל אמיתי (xlsx), בלי ספריות: הקובץ נבנה בדפדפן.
// למה לא CSV: אקסל מפרש בעצמו את מה שכתוב ב־CSV. מספר טלפון שמתחיל ב־"+" הופך לנוסחה ומוצג כמספר שלילי,
// ותאריכים ומספרים ארוכים משתנים. בקובץ xlsx כל עמודה מקבלת סוג מפורש (טקסט, מספר, אחוז), והגיליון מגיע מסודר:
// מימין לשמאל, שורת כותרת מודגשת וקפואה, סינון בכותרות ורוחב מתאים לכל עמודה.

const enc = new TextEncoder();
const xml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = i => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

let crcTable = null;
function crc32(bytes) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** קובץ ZIP בלי דחיסה (הגיליונות קטנים, ואקסל קורא אותו כרגיל) */
function zip(files) {
  const chunks = []; const central = [];
  let offset = 0;
  const u16 = n => [n & 0xff, (n >>> 8) & 0xff];
  const u32 = n => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  for (const [name, text] of files) {
    const data = enc.encode(text); const nameBytes = enc.encode(name); const crc = crc32(data);
    const head = [...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0)];
    chunks.push(Uint8Array.from(head), nameBytes, data);
    central.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length),
      ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), nameBytes);
    offset += head.length + nameBytes.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(size), ...u32(offset), ...u16(0)]);
  return new Blob([...chunks, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/**
 * @param {{ sheetName?: string, columns: { header: string, type?: 'text'|'number'|'percent', width?: number }[], rows: any[][], note?: string }} sheet
 *   type percent: הערך הוא שבר (0.87) ומוצג כ־87%. ערך ריק נשאר תא ריק.
 *   note: שורה אחת מתחת לטבלה, אחרי שורה ריקה, מחוץ לסינון (בדוח נוכחות: שורת החישוב)
 * @returns {Blob}
 */
export function buildXlsx({ sheetName = 'גיליון', columns, rows, note = '' }) {
  const cell = (ref, value, type, first = false) => {
    if (value == null || value === '') return '';
    if (type === 'number' && Number.isFinite(Number(value))) return `<c r="${ref}" s="4"><v>${Number(value)}</v></c>`;
    // אחוזים בצבעים של המערכת: ירוק מעל 70%, צהוב מעל 40%, אדום מתחת
    if (type === 'percent' && Number.isFinite(Number(value))) { const v = Number(value); return `<c r="${ref}" s="${v > 0.7 ? 5 : v > 0.4 ? 6 : 7}"><v>${v}</v></c>`; }
    // סימני נוכחות בצבעים של הטבלה במערכת; העמודה הראשונה (השם) מודגשת
    const text = String(value);
    const st = first ? 12 : /^(נוכח|✓)/.test(text) ? 8 : /^(חסר|נעדר|✗)/.test(text) ? 9 : /^(אישור|א$)/.test(text) ? 10 : /^איחור/.test(text) ? 11 : 2;
    return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  };
  const widths = columns.map((c, i) => c.width ?? Math.min(46, Math.max(8, c.header.length + 3, ...rows.slice(0, 400).map(r => String(r[i] ?? '').length + 2))));
  const head = `<row r="1" ht="22" customHeight="1">${columns.map((c, i) => `<c r="${colName(i)}1" s="1" t="inlineStr"><is><t xml:space="preserve">${xml(c.header)}</t></is></c>`).join('')}</row>`;
  const body = rows.map((r, n) => `<row r="${n + 2}">${columns.map((c, i) => cell(`${colName(i)}${n + 2}`, r[i], c.type ?? 'text', i === 0)).join('')}</row>`).join('');
  const last = `${colName(columns.length - 1)}${rows.length + 1}`;
  const noteRow = note ? `<row r="${rows.length + 3}"><c r="A${rows.length + 3}" t="inlineStr"><is><t xml:space="preserve">${xml(note)}</t></is></c></row>` : '';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18"/><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${head}${body}${noteRow}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>
<fills count="8"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF334237"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9F2E3"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF5D6"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF8D7DA"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDBE7FB"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDECC8"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFE0DACF"/></left><right style="thin"><color rgb="FFE0DACF"/></right><top style="thin"><color rgb="FFE0DACF"/></top><bottom style="thin"><color rgb="FFE0DACF"/></bottom></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="13">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="49" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="9" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="9" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="9" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="9" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="49" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="49" fontId="0" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="49" fontId="0" fillId="7" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
<xf numFmtId="49" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
</cellXfs></styleSheet>`;
  const safeName = xml(String(sheetName).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'גיליון');
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="${safeName}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', sheet],
  ]);
}

/** בונה את הקובץ ומוריד אותו */
export function downloadXlsx(filename, sheet) {
  // the Android app: a WebView cannot download a blob: link, so the file goes to the app, which saves it in Downloads
  if (window.RishumNative?.saveFile) { import('./native.mjs').then(n => n.appSaveBlob(buildXlsx(sheet), filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`)); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(buildXlsx(sheet));
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
