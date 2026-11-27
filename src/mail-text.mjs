// גוף המייל כטקסט נקי: פענוח קידוד (base64 / quoted-printable / charset), המרה של HTML לטקסט, וניקוי שאריות של תבניות.
// הטקסט שיוצא מכאן הוא מה שמוצג במסך המייל, מה שה־AI והמחברים קוראים, ומה שנכנס לתזכורת. HTML לא מוצג אף פעם כמו שהוא.
// ציטוטים (תשובה על הודעה קודמת) נשמרים כשורות שמתחילות ב־"> " לפי העומק, כדי שהמסך יוכל לקפל אותם.
// round 22: everything here reads mail that anyone in the world can send, so every pass is linear in the length of the input
// (no regex that can backtrack over a long run, no string read again for every piece), a part is cut to MAIL_TEXT_MAX characters
// (on a whole character, with a note at its end), and no control character from the mail reaches the text.

/** the longest text of one part that is shown (characters); a bigger part is cut, with TRUNCATED at its end */
export const MAIL_TEXT_MAX = 2_000_000;
/** the note at the end of a part that was cut */
export const TRUNCATED = '[ההודעה קוצרה]';
const TRUNC_TAIL = `\n${TRUNCATED}`;
/** quoted-printable read before decoding (characters); a longer source is cut, and the decoded text gets the note */
const QP_SOURCE_MAX = MAIL_TEXT_MAX;
/** control characters (C0) that never come from a mail: everything but tab, newline and carriage return. Form feed becomes a space.
 * The quote markers below are made of \u0002, so a mail can never make one, raw or as an entity (&#2;). */
const CONTROL = /[\u0000-\u0008\u000b\u000e-\u001f]/g;
const noControl = s => s.replace(CONTROL, '').replace(/\f/g, ' ');
/** quote levels written as "> " (a deeper level is written as this many) */
const QUOTE_DEPTH_MAX = 50;
/** links open inside each other at once (deeper ones are read as text) */
const LINK_DEPTH_MAX = 8;

/** at most MAIL_TEXT_MAX characters (never half a surrogate pair), and the note at the end when something was cut */
export function capText(value) {
  const s = String(value ?? '');
  if (s.length <= MAIL_TEXT_MAX + TRUNC_TAIL.length) return s;
  let end = MAIL_TEXT_MAX;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end) + TRUNC_TAIL;
}

const NAMED = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", zwnj: '', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
  euro: '€', pound: '£', cent: '¢', yen: '¥', deg: '°', times: '×', divide: '÷', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  harr: '↔', hearts: '♥', sect: '§', para: '¶', plusmn: '±', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ', prime: '′', Prime: '″',
  dagger: '†', Dagger: '‡', permil: '‰', iexcl: '¡', iquest: '¿', check: '✓', minus: '−', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', ordm: 'º', ordf: 'ª', acute: '´',
  uml: '¨', cedil: '¸', macr: '¯', not: '¬', brvbar: '¦', curren: '¤', iuml: 'ï', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', aacute: 'á', ccedil: 'ç', ouml: 'ö', uuml: 'ü', auml: 'ä', szlig: 'ß',
};

/** פענוח ישויות HTML (&quot; &#39; &#x5D0; &rsquo; ...). ישות לא מוכרת נשארת כמו שהיא. */
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,31});/gi, (all, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (code === 160) return ' ';
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
    }
    return Object.hasOwn(NAMED, name) ? NAMED[name] : Object.hasOwn(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()] : all;
  });
}

const CHARSETS = { utf8: 'utf-8', 'iso-8859-8-i': 'iso-8859-8', 'iso-8859-8-e': 'iso-8859-8', cp1255: 'windows-1255', 'x-cp1255': 'windows-1255', 'us-ascii': 'utf-8', ascii: 'utf-8', latin1: 'iso-8859-1' };

/** בתים -> טקסט לפי ה־charset שבכותרת. charset לא מוכר או חסר: UTF-8, ואם זה נראה שבור, Windows-1255 (עברית ישנה). */
export function decodeBytes(bytes, charset) {
  const want = String(charset ?? '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  const label = CHARSETS[want] ?? (want || 'utf-8');
  let text;
  try { text = new TextDecoder(label).decode(bytes); } catch { text = new TextDecoder('utf-8').decode(bytes); }
  if (!want && /\ufffd/.test(text)) {
    try { const alt = new TextDecoder('windows-1255').decode(bytes); if (/[\u05d0-\u05ea]/.test(alt)) return alt; } catch { /* נשאר UTF-8 */ }
  }
  return text;
}

/** האם הטקסט עדיין מקודד ב־quoted-printable (=D7=A9=D7=9C, שבירות שורה רכות "=" בסוף שורה, =3D) */
export function looksQuotedPrintable(text, declared = false) {
  const s = String(text ?? '');
  // (counted only as far as the rule needs: the matches are never collected into arrays)
  const count = (re, max) => { let n = 0; re.lastIndex = 0; while (n < max && re.exec(s)) n++; return n; };
  const hex = count(/=[0-9A-F]{2}/g, 12);
  const soft = count(/=\r?\n/g, 2);
  const eq = count(/=3D/g, 2);
  if (declared) return hex >= 2 || soft >= 1;
  return eq >= 2 || (soft >= 2 && hex >= 3) || hex >= 12 && /(=[CD][0-9A-F]=[89AB][0-9A-F]){3}/.test(s);
}

const hexValue = c => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
const UTF8 = new TextEncoder();
/**
 * quoted-printable -> בתים. One pass into one byte array: "=XX" is a byte, a soft line break ("=" at the end of a line) is nothing,
 * and the text between them is encoded as UTF-8 in one go (round 22: a Buffer for every non-ASCII character took seconds).
 */
export function decodeQuotedPrintable(text) {
  const s = String(text ?? '').replace(/=\r?\n/g, '');
  const out = new Uint8Array(s.length * 3);          // a UTF-16 unit is at most 3 bytes of UTF-8
  let n = 0, i = 0;
  while (i < s.length) {
    const eq = s.indexOf('=', i);
    const stop = eq < 0 ? s.length : eq;
    if (stop > i) { n += UTF8.encodeInto(s.slice(i, stop), out.subarray(n)).written; i = stop; }
    if (eq < 0) break;
    const hi = hexValue(s.charCodeAt(eq + 1)), lo = hi < 0 ? -1 : hexValue(s.charCodeAt(eq + 2));
    if (lo >= 0) { out[n++] = hi * 16 + lo; i = eq + 3; } else { out[n++] = 61; i = eq + 1; }
  }
  return out.subarray(0, n);
}

/** חלק בהודעה (Gmail API: body.data ב־base64url, וכותרות של החלק) -> טקסט */
export function decodePart(part) {
  const headers = Object.fromEntries((part?.headers ?? []).map(h => [String(h.name).toLowerCase(), String(h.value ?? '')]));
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(headers['content-type'] ?? '')?.[1] ?? null;
  const cte = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  const bytes = Buffer.from(String(part?.body?.data ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  let text = decodeBytes(bytes, charset);
  // Gmail מפענח את ה־quoted-printable בעצמו, אבל הודעה שהועברה כקובץ או נשלחה עם כותרות שגויות מגיעה לפעמים מקודדת
  if (looksQuotedPrintable(text.slice(0, QP_SOURCE_MAX), cte.includes('quoted-printable'))) {
    // a huge part: only its start is decoded, cut before an "=XX" (never inside it), and without a UTF-8 character cut in half
    // (half a character would make the whole part look like Windows-1255 below)
    let src = text, cut = false;
    if (src.length > QP_SOURCE_MAX) {
      let end = QP_SOURCE_MAX;
      const tail = src.slice(end - 2, end);
      if (tail[1] === '=') end -= 1; else if (tail[0] === '=') end -= 2;        // "...=" or "...=X" (or a soft break "=\r" cut in half)
      src = src.slice(0, end);
      cut = true;
    }
    let raw = decodeQuotedPrintable(src);
    if (cut && (!charset || /^(?:utf-?8|us-ascii|ascii)$/i.test(String(charset).trim().replace(/^["']|["']$/g, '')))) raw = withoutPartialUtf8(raw);
    text = decodeBytes(raw, charset);
    // the source was cut: the text says so even when it is shorter than MAIL_TEXT_MAX
    if (cut) { text = capText(text); return text.endsWith(TRUNC_TAIL) ? text : text + TRUNC_TAIL; }
  }
  return capText(text);
}

/** bytes without an incomplete UTF-8 character at their end */
function withoutPartialUtf8(bytes) {
  let i = bytes.length - 1;
  let back = 0;
  while (i >= 0 && back < 3 && (bytes[i] & 0xc0) === 0x80) { i--; back++; }       // continuation bytes
  if (i < 0) return bytes;
  const lead = bytes[i];
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return need > back + 1 ? bytes.subarray(0, i) : bytes;
}

// תווים בלתי נראים שמשמשים לריפוד בתבניות שיווק (preheader) ושוברים את התצוגה. ZWJ (אימוג'י) ו־RLM/LRM (כיווניות) נשארים.
const INVISIBLE = /[\u200b\u200c\u2060\ufeff\u034f\u00ad\u180e]/g;

const isSpaceTab = c => c === 32 || c === 9;
/** a line without spaces and tabs at its end (by hand: /[ \t]+$/ is quadratic on a long run of spaces inside the line) */
const trimEndSpaces = l => { let e = l.length; while (e && isSpaceTab(l.charCodeAt(e - 1))) e--; return l.slice(0, e); };
const trimSpaces = l => { let a = 0; while (a < l.length && isSpaceTab(l.charCodeAt(a))) a++; return trimEndSpaces(l.slice(a)); };

/** ניקוי משותף: שורות ריקות, רווחים בסוף שורה, תווים בלתי נראים */
export function tidy(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/\u00a0/g, ' ')
    .split('\n').map(trimEndSpaces).map(l => (/^[\s>]*$/.test(l) && !/^>/.test(l.trim()) ? '' : l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** טקסט רגיל של מייל: בלי שאריות של מערכות דיוור (<%...%>, {{...}}), בלי הפניות לתמונות פנימיות ([cid:...]) */
export function cleanPlain(text) {
  const raw = capText(text);
  const templated = /<%[^%>]{0,200}%>|\*\|[A-Z_:]{2,40}\|\*/.test(raw);
  let out = raw
    .replace(/\(\s*<%[^%>]{0,200}%>\s*\)/g, '').replace(/<%[^%>]{0,200}%>/g, '')
    .replace(/\[cid:[^\]]{0,300}\]/gi, '').replace(/\[image:[^\]]{0,300}\]/gi, '')
    .replace(/\*\|[A-Z_:]{2,40}\|\*/g, '');
  // מה שנשאר משורת "Unsubscribe ( <%...%> )" אחרי שהקישור הוסר: שורה של מילים בלי קישור
  if (templated) out = out.replace(/^[ \t]*(?:unsubscribe(?: preferences)?|manage preferences|view (?:it )?in (?:your )?browser)(?:[ \t]*[-|·•][ \t]*(?:unsubscribe(?: preferences)?|manage preferences))*[ \t]*$/gim, '');
  return tidy(out);
}

/** האם "טקסט רגיל" הוא בעצם HTML (יש שולחים שמכניסים HTML לחלק של הטקסט) */
export function looksLikeHtml(text) {
  const s = String(text ?? '').slice(0, MAIL_TEXT_MAX).trim();
  if (/^<!doctype html|^<html[\s>]/i.test(s)) return true;
  // three tags (as /<(?:html|...)\b[^>]*>/g counted them), found in one pass: a tag start, then the first '>' after it.
  // ([^>]*> itself rescans to the end for every "<div" that has no '>' after it: quadratic.)
  const start = /<(?:html|body|div|p|br|table|tr|td|span|font|a\s|img\s|style|head|meta|ul|li|blockquote)\b/gi;
  let count = 0;
  for (let m; (m = start.exec(s));) {
    const gt = s.indexOf('>', start.lastIndex);
    if (gt < 0) break;                       // no '>' after this one: none after any later one either
    if (++count >= 3) return true;
    start.lastIndex = gt + 1;
  }
  return false;
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'form', 'fieldset', 'address', 'center', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'pre', 'hr']);
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'track', 'embed', 'param', 'keygen']);
const SKIP = new Set(['head', 'style', 'script', 'title', 'noscript', 'template', 'svg', 'xml', 'object', 'iframe', 'video', 'audio', 'canvas', 'select', 'button', 'map', 'math']);
const Q_OPEN = '\u0002q+\u0002', Q_CLOSE = '\u0002q-\u0002';

const attrOf = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? noControl(decodeEntities(m[1] ?? m[2] ?? m[3] ?? '')) : null;      // (&#2; decodes to a control character: removed)
};
const hidden = attrs => /(?:^|\s)hidden(?:\s|=|$)/i.test(attrs) || /display\s*:\s*none|mso-hide\s*:\s*all|visibility\s*:\s*hidden/i.test(attrOf(attrs, 'style') ?? '');

/**
 * Removes every span from `open` to the first `close` after it, left to right: the same as the lazy regex /open[\s\S]*?close/g
 * (with toEnd: /open[\s\S]*?(?:close|$)/g), but in one pass. A regex like that rescans to the end for every unclosed `open`.
 */
function stripSpans(s, open, close, toEnd) {
  let out = '', i = 0;
  for (;;) {
    const a = s.indexOf(open, i);
    if (a < 0) break;
    const b = s.indexOf(close, a + open.length);
    if (b < 0) { if (toEnd) { out += s.slice(i, a); i = s.length; } break; }      // no close after this one: none after a later one either
    out += s.slice(i, a);
    i = b + close.length;
  }
  return out + s.slice(i);
}

// ===== Reading tags in one linear pass (the old tag regex took minutes on "<a x<a x<a x...") =====
// The grammar is the old one: <name attr attr=value attr="value" ...> or .../>, attributes separated by white space (JS \s).
// One difference, never seen in a real e-mail: an attribute name or an unquoted value cannot hold '<' (a quoted value can, as before).
const isWs = c => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 5760 || (c >= 8192 && c <= 8202) || c === 8232 || c === 8233 || c === 8239 || c === 8287 || c === 12288 || c === 65279;
const isAlpha = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isTagNameChar = c => isAlpha(c) || (c >= 48 && c <= 57) || c === 95 || c === 58 || c === 46 || c === 45;      // [\w:.-]
const isAttrNameChar = c => c === c && !isWs(c) && c !== 34 && c !== 39 && c !== 47 && c !== 60 && c !== 61 && c !== 62;   // not " ' / < = > (NaN: the end)
const isValueChar = c => c === c && !isWs(c) && c !== 34 && c !== 39 && c !== 60 && c !== 62;

/**
 * One tag at src[p] === '<': { name, closing, attrs (the raw attribute text, as the old regex captured it), end, selfClosing },
 * or null (the '<' is text). After the tag name the parse depends only on the position, so a position that already led to a
 * failed attempt is marked in `failed` and never read again; a tag that was read successfully is never entered again either.
 * With names and unquoted values stopping at '<' and quoted values jumped over to their closing quote, every character is read
 * a bounded number of times: the whole scan is linear.
 */
function readTag(src, p, failed) {
  const n = src.length;
  let j = p + 1;
  const closing = src.charCodeAt(j) === 47;
  if (closing) j++;
  if (!isAlpha(src.charCodeAt(j))) return null;
  const nameStart = j;
  while (j < n && isTagNameChar(src.charCodeAt(j))) j++;
  const name = src.slice(nameStart, j);
  const attrsStart = j;
  const path = [];
  let last = j, end = -1;
  for (;;) {
    if (failed[j]) break;
    path.push(j);
    const before = j;
    while (j < n && isWs(src.charCodeAt(j))) j++;
    const c = src.charCodeAt(j);
    if (c === 62) { end = j + 1; break; }
    if (c === 47 && src.charCodeAt(j + 1) === 62) { end = j + 2; break; }
    if (j === before || !isAttrNameChar(c)) break;               // attributes are separated by white space
    while (j < n && isAttrNameChar(src.charCodeAt(j))) j++;
    let k = j;
    while (k < n && isWs(src.charCodeAt(k))) k++;
    if (src.charCodeAt(k) === 61) {
      k++;
      while (k < n && isWs(src.charCodeAt(k))) k++;
      const q = src.charCodeAt(k);
      if (q === 34 || q === 39) {
        const e = src.indexOf(q === 34 ? '"' : "'", k + 1);
        if (e < 0) break;
        j = e + 1;
      } else {
        const v = k;
        while (k < n && isValueChar(src.charCodeAt(k))) k++;
        if (k === v) break;
        j = k;
      }
    }
    last = j;
  }
  if (end < 0) { for (const s of path) failed[s] = 1; return null; }
  return { name, closing, attrs: src.slice(attrsStart, last), end, selfClosing: src.charCodeAt(end - 2) === 47 };
}

/** walks HTML once: onText(text) for each run of text (a '<' that starts no tag is text), onTag(tag) for each tag */
function scanHtml(src, onText, onTag) {
  const n = src.length;
  const failed = new Uint8Array(n + 1);
  let i = 0, text = '';
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { text += src.slice(i); break; }
    text += src.slice(i, lt);
    const tag = readTag(src, lt, failed);
    if (!tag) { text += '<'; i = lt + 1; continue; }
    if (text) { onText(text); text = ''; }
    onTag(tag);
    i = tag.end;
  }
  if (text) onText(text);
}

/**
 * HTML -> טקסט נקי. בלי הערות, סגנונות, תוכן מוסתר ותגים; קישורים נשמרים כ"טקסט <כתובת>"; ציטוט (blockquote) הופך לשורות "> ".
 */
export function htmlToText(html) {
  // a part that was cut (capText) ends with the note: it is taken off before the HTML is read, and written again at the end
  // (control characters go first: the mail can never bring a quote marker, \u0002, into the text, a link or an attribute)
  let src = noControl(capText(html));
  const cut = src.endsWith(TRUNC_TAIL);
  if (cut) src = src.slice(0, -TRUNC_TAIL.length);
  src = stripSpans(src, '<!--', '-->', true);
  src = stripSpans(src, '<![CDATA[', ']]>', false);
  src = stripSpans(src, '<!', '>', false);
  src = stripSpans(src, '<?', '?>', false);
  // The output is kept as pieces with its last character: out.endsWith() on a string that keeps growing copies it every time
  // (quadratic: 300K of "<li>x" took 14 seconds).
  const parts = [];
  let lastCode = -1;
  const put = s => { if (s) { parts.push(s); lastCode = s.charCodeAt(s.length - 1); } };
  let pre = 0;
  let skipTag = null, skipDepth = 0;               // תגית שכל התוכן שלה מדולג (סגנון, תסריט, תוכן מוסתר)
  // open links: { href, from } (from = the piece where its text starts). At most LINK_DEPTH_MAX are open at once: a link inside a
  // link inside ... deeper than that is read as text, so the text of a link is never collected again for every link around it.
  const links = [];
  let ignoredLinks = 0;
  const nl = () => { if (lastCode !== 10) put('\n'); };
  scanHtml(src, text => {
    if (skipTag) return;
    // (an entity can decode to a control character, &#2; is the quote marker below: removed again after decoding)
    const t = noControl(decodeEntities(text));
    put(pre ? t : t.replace(/[ \t\r\n\f]+/g, ' '));
  }, ({ name: rawName, closing, attrs, selfClosing: slash }) => {
    const name = rawName.toLowerCase();
    const selfClosing = slash || VOID.has(name);
    if (skipTag) {
      if (name === skipTag) { if (closing) skipDepth--; else if (!selfClosing) skipDepth++; if (skipDepth <= 0) skipTag = null; }
      return;
    }
    if (!closing && (SKIP.has(name) || /^(o|v|w):/.test(name) && name !== 'o:p' || (!selfClosing && hidden(attrs)))) {
      if (!selfClosing) { skipTag = name; skipDepth = 1; }
      return;
    }
    if (name === 'br') { put('\n'); return; }
    if (name === 'hr') { nl(); put('\n'); return; }
    if (name === 'blockquote') { nl(); put(closing ? `${Q_CLOSE}\n` : `${Q_OPEN}\n`); return; }
    if (name === 'pre') { nl(); pre += closing ? -1 : 1; pre = Math.max(0, pre); return; }
    if (name === 'li') { if (!closing) { nl(); put('• '); } else nl(); return; }
    if (name === 'td' || name === 'th') { if (closing) put(' '); return; }
    if (name === 'img') return;
    if (name === 'a') {
      if (!closing) {
        if (links.length >= LINK_DEPTH_MAX) ignoredLinks++;
        else links.push({ href: attrOf(attrs, 'href'), from: parts.length });
        return;
      }
      if (ignoredLinks) { ignoredLinks--; return; }
      const link = links.pop();
      if (!link) return;
      const href = String(link.href ?? '').trim();
      const label = parts.slice(link.from).join('').replace(/\s+/g, ' ').trim();
      if (/^(https?:|mailto:)/i.test(href)) {
        const bare = href.replace(/^mailto:/i, '');
        const same = label && (label === href || label === bare || href.replace(/\/$/, '').endsWith(label.replace(/^https?:\/\//, '').replace(/\/$/, '')));
        if (!label) put(href);
        else if (!same) put(` <${href}>`);
      }
      return;
    }
    if (BLOCK.has(name)) nl();
  });
  // ציטוטים: כל שורה בתוך blockquote מקבלת "> " לפי העומק
  const lines = [];
  let depth = 0;
  for (const raw of parts.join('').split('\n')) {
    // the markers of a line, left to right, in one pass (only this code writes them: the mail's control characters were removed)
    let line = raw, marker = false;
    if (raw.includes('\u0002')) {
      line = '';
      for (const piece of raw.split(/(\u0002q[+-]\u0002)/)) {
        if (piece === Q_OPEN) { depth++; marker = true; } else if (piece === Q_CLOSE) { depth = Math.max(0, depth - 1); marker = true; } else line += piece;
      }
    }
    const text = trimSpaces(line);
    if (marker && !text) continue;                   // שורה שהייתה רק תחילת ציטוט או סופו
    // שורה ריקה בתוך ציטוט נשארת ריקה (המסך ממשיך את הציטוט אחריה)
    lines.push(depth && text ? `${'> '.repeat(Math.min(depth, QUOTE_DEPTH_MAX))}${text}` : text);
  }
  return tidy(lines.join('\n') + (cut ? `\n\n${TRUNCATED}` : ''));
}

/**
 * הטקסט שמוצג להודעה. הטקסט הרגיל קודם (זה מה שהשולח כתב), אלא אם הוא בעצם HTML, ריק, או תקציר קצר של גרסת ה־HTML.
 */
export function bodyText(plain, html) {
  if (plain != null) plain = capText(plain);
  if (html) html = capText(html);
  const p = plain == null ? '' : looksLikeHtml(plain) ? htmlToText(plain) : cleanPlain(plain);
  if (!html) return p;
  const h = htmlToText(html);
  if (!p.trim()) return h;
  // "This message requires HTML", או טקסט שחסרים בו רוב התוכן
  if (p.length < 160 && h.length > p.length * 3) return h;
  return p;
}
