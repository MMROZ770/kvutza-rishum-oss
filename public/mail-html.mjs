// The formatted body of an outgoing e-mail: one closed list of tags and attributes, the same in the browser (paste, draft restore)
// and on the server (before sending and before saving a draft). Pure string code, no DOM, so the server runs exactly this.
// Allowed: b, strong, i, em, u, ul, ol, li, p, div, br, a (href: http, https, mailto only), and a font size from a fixed set.
// Everything else is dropped: the tag goes and its text stays, except script / style / iframe / svg and the like, whose content goes too.
// Attributes are never copied: the output is built from scratch, so no on*, no free style, no javascript: can pass through.

/** the longest subject of an e-mail (characters) */
export const SUBJECT_MAX = 500;
/** the longest HTML body accepted from a client (characters, before cleaning) */
export const MAIL_HTML_MAX = 300_000;

/**
 * The font sizes of the editor: [key, label, <font size> in the editor, px in the e-mail]. "normal" adds no tag.
 * The editor uses <font size> (no style attribute: the site's CSP blocks inline styles), the e-mail uses <span style="font-size:..px">.
 */
export const FONT_SIZES = [['small', 'קטן', 2, 13], ['normal', 'רגיל', 3, null], ['large', 'גדול', 4, 18], ['huge', 'גדול מאוד', 5, 24]];
const SIZE_BY_KEY = new Map(FONT_SIZES.map(s => [s[0], s]));

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'base', 'area', 'col', 'embed', 'param', 'source', 'track', 'wbr', 'keygen']);
/** dropped together with everything inside them */
const DROP = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'template', 'noscript', 'noembed', 'noframes', 'head', 'title',
  'textarea', 'select', 'svg', 'math', 'xmp', 'plaintext', 'canvas', 'audio', 'video', 'picture', 'map', 'datalist']);
const KEEP = new Set(['b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'p', 'div']);
/** block elements of pasted content (Word, Google Docs, web pages): kept as a line of their own */
const AS_DIV = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'main', 'figure', 'figcaption',
  'address', 'center', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'caption', 'dl', 'dt', 'dd', 'details', 'summary', 'fieldset', 'legend', 'form']);
const MAX_DEPTH = 60;

const NAMED = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', sol: '/', lpar: '(', rpar: ')', period: '.', comma: ',',
  zwnj: '‌', zwj: '‍', lrm: '‎', rlm: '‏', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', bdquo: '„', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', deg: '°', times: '×', laquo: '«', raquo: '»' };

/** decodes HTML entities (&amp; &#1488; &#x5D0;). An unknown named entity stays as it is (and is escaped again on output). */
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]{1,6};?|#\d{1,7};?|[a-z][a-z0-9]{1,31};)/gi, (all, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�';
    }
    const name = ref.slice(0, -1);
    return Object.hasOwn(NAMED, name) ? NAMED[name] : Object.hasOwn(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()] : all;
  });
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
export const escapeText = s => String(s ?? '').replace(CONTROL, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const escapeAttr = s => String(s ?? '').replace(CONTROL, '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A link target that may go into an e-mail: http, https or mailto only, parsed the way a browser parses it (entities, tabs and
 * newlines inside "java\nscript:" included). Returns the normalized URL, or null.
 */
export function safeHref(raw) {
  const r = String(raw ?? '');
  if (r.length > 8192) return null;                  // no link target is this long (and nothing below runs on a huge value)
  const d = decodeEntities(r).replace(/[\t\n\r]/g, '');
  let a = 0, b = d.length;                           // trimmed by hand: a "spaces at the end" regex is quadratic on long runs of spaces
  while (a < b && d.charCodeAt(a) <= 32) a++;
  while (b > a && d.charCodeAt(b - 1) <= 32) b--;
  const s = d.slice(a, b).replace(/[\u0000-\u001f\u007f]/g, '');
  if (!s || s.length > 2048) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname ? u.href : null;
  if (u.protocol === 'mailto:') {
    let address;
    try { address = decodeURIComponent(u.pathname.split('?')[0] || ''); } catch { return null; }      // a broken %-escape (mailto:a@b%E0): not a link
    return /^[^\s@]+@[^\s@]+$/.test(address) ? u.href : null;
  }
  return null;
}

/** what the user typed in the link box -> a link target: "www.x.org" and "x.org/a" get https://, an address gets mailto:. null = not a link. */
export function linkFromInput(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 2048) return null;
  if (s.length <= 320 && /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]{2,}$/.test(s)) return safeHref(`mailto:${s}`);
  if (/^(https?:|mailto:)/i.test(s)) return safeHref(s);
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^:/]+:\d+/.test(s)) return null;           // another scheme (javascript:, data:, ftp:...)
  if (/^[^\s/]+\.[^\s/]{2,}/.test(s)) return safeHref(`https://${s}`);
  return null;
}

/** the value of one attribute of a tag read by readTag (the first one wins, as in a browser) */
const attrOf = (attrs, name) => attrs.find(a => a[0] === name)?.[1] ?? null;

/** a size key from <font size="N"> (1-7, +N, -N) */
function sizeFromFont(value) {
  const v = String(value ?? '').trim();
  if (!/^[+-]?\d$/.test(v)) return null;
  const n = /^[+-]/.test(v) ? 3 + Number(v) : Number(v);
  return n <= 2 ? 'small' : n === 3 ? 'normal' : n === 4 ? 'large' : 'huge';
}
const KEYWORD_PX = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48, smaller: 13, larger: 19 };
/** a size key from style="font-size: ..." (px, pt, em, rem, %, keywords); anything else is ignored */
function sizeFromStyle(style) {
  const m = /(?:^|;)\s*font-size\s*:\s*([^;]+)/i.exec(decodeEntities(String(style ?? '').slice(0, 2000)));
  if (!m) return null;
  const v = m[1].trim().toLowerCase().replace(/\s*!important$/, '');
  let px = KEYWORD_PX[v] ?? null;
  const n = /^(\d+(?:\.\d+)?)(px|pt|em|rem|%)$/.exec(v);
  if (n) px = n[2] === 'px' ? Number(n[1]) : n[2] === 'pt' ? Number(n[1]) * 4 / 3 : n[2] === '%' ? Number(n[1]) * 0.16 : Number(n[1]) * 16;
  if (px == null || !Number.isFinite(px)) return null;
  return px < 14.5 ? 'small' : px < 17 ? 'normal' : px < 21 ? 'large' : 'huge';
}

/** comments, doctype, processing instructions and CDATA are removed before the tags are read */
const stripMarkup = s => s.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, '').replace(/<![^>]*>?/g, '').replace(/<\?[^>]*>?/g, '');

// ===== Reading tags: one linear pass, no regex (a tag regex with optional attributes is quadratic on "<a x<a x<a x...") =====
const isSpace = c => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
const isNameStart = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = c => isNameStart(c) || (c >= 48 && c <= 57) || c === 95 || c === 58 || c === 46 || c === 45;      // [\w:.-]
const isAttrNameChar = c => c === c && !isSpace(c) && c !== 34 && c !== 39 && c !== 47 && c !== 60 && c !== 61 && c !== 62;   // not " ' / < = > (NaN: the end)
const isUnquotedChar = c => c === c && !isSpace(c) && c !== 34 && c !== 39 && c !== 60 && c !== 62 && c !== 96;

/**
 * One tag at src[p] === '<': { name, closing, attrs: [[name, value]], end }, or null when it is not a tag (the '<' is then text).
 * It never reads past the next '<' (not even inside a quoted value), so a failed attempt costs at most the characters up to
 * that '<', and every character is read by at most one attempt: the whole scan is linear in the length of the input.
 */
function readTag(src, p) {
  const n = src.length;
  let j = p + 1;
  const closing = src.charCodeAt(j) === 47;
  if (closing) j++;
  if (!isNameStart(src.charCodeAt(j))) return null;
  const start = j;
  while (j < n && isNameChar(src.charCodeAt(j))) j++;
  const name = src.slice(start, j).toLowerCase();
  const attrs = [];
  for (;;) {
    const before = j;
    while (j < n && isSpace(src.charCodeAt(j))) j++;
    const c = src.charCodeAt(j);
    if (c === 62) return { name, closing, attrs, end: j + 1 };
    if (c === 47 && src.charCodeAt(j + 1) === 62) return { name, closing, attrs, end: j + 2 };
    if (j === before || !isAttrNameChar(c)) return null;        // attributes are separated by white space; '<', a stray quote or the end: not a tag
    const a = j;
    while (j < n && isAttrNameChar(src.charCodeAt(j))) j++;
    const attr = src.slice(a, j).toLowerCase();
    let k = j;
    while (k < n && isSpace(src.charCodeAt(k))) k++;
    let value = '';
    if (src.charCodeAt(k) === 61) {
      k++;
      while (k < n && isSpace(src.charCodeAt(k))) k++;
      const q = src.charCodeAt(k);
      if (q === 34 || q === 39) {
        let e = k + 1;
        while (e < n && src.charCodeAt(e) !== q && src.charCodeAt(e) !== 60) e++;
        if (src.charCodeAt(e) !== q) return null;                 // no closing quote before the next '<' or the end
        value = src.slice(k + 1, e);
        j = e + 1;
      } else {
        const v = k;
        while (k < n && isUnquotedChar(src.charCodeAt(k))) k++;
        if (k === v) return null;
        value = src.slice(v, k);
        j = k;
      }
    }
    attrs.push([attr, value]);
  }
}

/** walks HTML once: onText(text) for each run of text (a '<' that starts no tag is text), onTag(tag) for each tag */
function scan(src, onText, onTag) {
  const n = src.length;
  let i = 0, text = '';
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { text += src.slice(i); break; }
    text += src.slice(i, lt);
    const tag = readTag(src, lt);
    if (!tag) { text += '<'; i = lt + 1; continue; }
    if (text) { onText(text); text = ''; }
    onTag(tag);
    i = tag.end;
  }
  if (text) onText(text);
}

/** a line without the spaces at its end (by hand: /[ \t]+$/ is quadratic on a long run of spaces inside the line) */
const trimEndSpaces = l => { let e = l.length; while (e && (l.charCodeAt(e - 1) === 32 || l.charCodeAt(e - 1) === 9)) e--; return l.slice(0, e); };

/**
 * Cleans HTML by the closed list. mode: 'email' (font size as <span style="font-size:..px">) or 'editor' (as <font size>).
 * The output is always well formed: every tag that is opened is closed.
 */
export function sanitizeMailHtml(html, { mode = 'email', limit = MAIL_HTML_MAX } = {}) {
  const src = stripMarkup(String(html ?? '').slice(0, limit));
  const stack = [];                                  // { name, close }: close = the tag written for it, or null (a dropped tag)
  let out = '';
  let skip = null, skipDepth = 0;
  const closeTo = i => { while (stack.length > i) { const e = stack.pop(); if (e.close) out += `</${e.close}>`; } };
  const sizeTag = key => {
    const s = SIZE_BY_KEY.get(key);
    if (!s || !s[3]) return null;
    return mode === 'editor' ? { open: `<font size="${s[2]}">`, close: 'font' } : { open: `<span style="font-size:${s[3]}px">`, close: 'span' };
  };
  const translate = (name, attrs) => {
    if (name === 'b' || name === 'strong') {
      // Google Docs wraps a whole paste in <b style="font-weight:normal">: that is not bold
      const w = /(?:^|;)\s*font-weight\s*:\s*([^;]+)/i.exec(decodeEntities(String(attrOf(attrs, 'style') ?? '').slice(0, 2000)))?.[1]?.trim().toLowerCase();
      if (w && /^(normal|lighter|[1-5]00)$/.test(w)) return null;
      return { open: `<${name}>`, close: name };
    }
    if (KEEP.has(name)) return { open: `<${name}>`, close: name };
    if (AS_DIV.has(name)) return { open: '<div>', close: 'div' };
    if (name === 'a') {
      if (stack.some(e => e.close === 'a')) return null;               // no link inside a link
      const href = safeHref(attrOf(attrs, 'href') ?? '');
      return href ? { open: `<a href="${escapeAttr(href)}">`, close: 'a' } : null;
    }
    if (name === 'font') return sizeTag(sizeFromFont(attrOf(attrs, 'size')) ?? sizeFromStyle(attrOf(attrs, 'style')));
    if (name === 'span') return sizeTag(sizeFromStyle(attrOf(attrs, 'style')));
    return null;
  };
  scan(src, text => { if (!skip) out += escapeText(decodeEntities(text)); }, ({ name, closing, attrs }) => {
    if (skip) {
      if (name === skip) { skipDepth += closing ? -1 : 1; if (skipDepth <= 0) skip = null; }
      return;
    }
    if (DROP.has(name)) { if (!closing && !VOID.has(name)) { skip = name; skipDepth = 1; } return; }
    if (name === 'br' || name === 'hr') { out += '<br>'; return; }      // (</br> is a line break in a browser too)
    if (VOID.has(name)) return;
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { closeTo(i); break; }
      if (name === 'td' || name === 'th') out += ' ';
      return;
    }
    if (stack.length >= MAX_DEPTH) return;
    if (name === 'li') {                                                // a new item closes the previous one (<li>a<li>b)
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].close === 'ul' || stack[i].close === 'ol') break;
        if (stack[i].close === 'li') { closeTo(i); break; }
      }
    }
    const t = translate(name, attrs);
    if (t) out += t.open;
    stack.push({ name, close: t?.close ?? null });
  });
  closeTo(0);
  // empty formatting left by the editor (a size or bold switched on and off with nothing typed in it)
  for (let prev = ''; prev !== out;) { prev = out; out = out.replace(/<(b|strong|i|em|u|span|font|a)(?: [^>]*)?><\/\1>/g, ''); }
  return out;
}

/**
 * The text/plain part of an e-mail, made from its HTML: lines and paragraphs, "• " and "1. " for lists, a link as "text <url>".
 * The HTML is cleaned first, so only the tags of the closed list are read.
 */
export function htmlToPlain(html) {
  // (cleaned without the length limit again: the limit is for what a client sends, and cleaned HTML may be a little longer than that)
  const src = sanitizeMailHtml(html, { limit: Infinity });
  // The text is kept as pieces with its last two characters: out.endsWith() on a string that keeps growing copies it every time
  // (quadratic: 300K of "<li>" took 30 seconds).
  const parts = [];
  let last = -1, prev = -1;
  const put = s => {
    if (!s) return;
    parts.push(s);
    prev = s.length > 1 ? s.charCodeAt(s.length - 2) : last;
    last = s.charCodeAt(s.length - 1);
  };
  let lineStart = true;
  const lists = [];
  const links = [];                                  // { href, from }: cleaned HTML never has a link inside a link
  const nl = () => { if (parts.length && last !== 10) put('\n'); lineStart = true; };
  scan(src, text => {
    // white space collapses as in a browser; a non-breaking space does not (it is how the editor keeps two spaces)
    let t = decodeEntities(text).replace(/[ \t\r\n\f]+/g, ' ');
    if (lineStart) t = t.replace(/^ /, '');
    t = t.replace(/ /g, ' ');
    if (t) { put(t); lineStart = false; }
  }, ({ name, closing, attrs }) => {
    if (name === 'br') { put('\n'); lineStart = true; return; }
    if (name === 'div') { nl(); return; }
    if (name === 'p') { nl(); if (parts.length && !(last === 10 && prev === 10)) put('\n'); return; }      // a paragraph has an empty line before and after it
    if (name === 'ul' || name === 'ol') { nl(); if (closing) lists.pop(); else lists.push({ ordered: name === 'ol', n: 0 }); return; }
    if (name === 'li') {
      nl();
      if (!closing) { const l = lists.at(-1); put(`${'  '.repeat(Math.max(0, lists.length - 1))}${l?.ordered ? `${++l.n}.` : '•'} `); }
      return;
    }
    if (name === 'a') {
      if (!closing) { links.push({ href: decodeEntities(attrOf(attrs, 'href') ?? ''), from: parts.length }); return; }
      const link = links.pop();
      if (!link?.href) return;
      const label = parts.slice(link.from).join('').replace(/\s+/g, ' ').trim();
      const bare = link.href.replace(/^mailto:/i, '');
      const same = label && (label === link.href || label === bare || link.href.replace(/\/$/, '').endsWith(label.replace(/^https?:\/\//, '').replace(/\/$/, '')));
      if (!label) { put(bare); lineStart = false; } else if (!same) put(` <${bare}>`);
    }
  });
  return parts.join('').split('\n').map(trimEndSpaces).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** plain text -> editor HTML: a line per <div>, an empty line as <div><br></div> (as the browser writes it) */
export function textToHtml(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  return lines.map(line => `<div>${line ? escapeText(line).replace(/^ /, '&nbsp;').replace(/ {2}/g, ' &nbsp;') : '<br>'}</div>`).join('');
}

/**
 * The whole HTML document of an outgoing e-mail: right to left in every wrapper (html, body and the div around the text),
 * so Gmail and Outlook show the paragraphs right-aligned. `body` is HTML that was already cleaned.
 */
const RTL = 'direction:rtl;text-align:right';
const WRAP_HEAD = `<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>`
  + `<body dir="rtl" style="${RTL};margin:0;padding:0">`;
const WRAP_DIV = `<div dir="rtl" style="${RTL};font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">`;
const WRAP_TAIL = '</div></body></html>';
const WRAP_PRE = WRAP_DIV.replace('line-height:1.5"', 'line-height:1.5;white-space:pre-wrap"');      // plain text: its spaces kept
export function wrapMailHtml(body) {
  return `${WRAP_HEAD}${WRAP_DIV}${body}${WRAP_TAIL}`;
}

/**
 * The HTML that was wrapped by wrapMailHtml, without the wrapping (a draft saved from here and opened again), so that saving it
 * again does not add another wrapping <div> each time. Anything else (a draft edited in Gmail itself) comes back as it is.
 */
export function unwrapMailHtml(html) {
  const s = String(html ?? '');
  if (!s.endsWith(WRAP_TAIL)) return s;
  for (const head of [WRAP_HEAD + WRAP_DIV, WRAP_HEAD + WRAP_PRE]) if (s.startsWith(head)) return s.slice(head.length, s.length - WRAP_TAIL.length);
  return s;
}

/**
 * The HTML part of a plain-text e-mail: the text exactly as written, every character escaped (& first, then < > " '), a <br> for
 * each line break, white space kept, inside the same right-to-left wrapping. No link is guessed and no address becomes a link.
 */
export function plainTextHtml(text) {
  const body = String(text ?? '').replace(/\r\n?/g, '\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    .replace(/\n/g, '<br>');
  return `${WRAP_HEAD}${WRAP_PRE}${body}${WRAP_TAIL}`;
}
