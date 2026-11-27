// The text decoder of incoming mail as it was before round 22 (src/mail-text.mjs at commit 920eb8e). Kept only so that
// test/round22-mail-incoming.test.mjs can compare the new linear version with it on typical mails. Never import it in the app.
// גוף המייל כטקסט נקי: פענוח קידוד (base64 / quoted-printable / charset), המרה של HTML לטקסט, וניקוי שאריות של תבניות.
// הטקסט שיוצא מכאן הוא מה שמוצג במסך המייל, מה שה־AI והמחברים קוראים, ומה שנכנס לתזכורת. HTML לא מוצג אף פעם כמו שהוא.
// ציטוטים (תשובה על הודעה קודמת) נשמרים כשורות שמתחילות ב־"> " לפי העומק, כדי שהמסך יוכל לקפל אותם.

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
  const hex = (s.match(/=[0-9A-F]{2}/g) ?? []).length;
  const soft = (s.match(/=\r?\n/g) ?? []).length;
  const eq = (s.match(/=3D/g) ?? []).length;
  if (declared) return hex >= 2 || soft >= 1;
  return eq >= 2 || (soft >= 2 && hex >= 3) || hex >= 12 && /(=[CD][0-9A-F]=[89AB][0-9A-F]){3}/.test(s);
}

/** quoted-printable -> בתים */
export function decodeQuotedPrintable(text) {
  const s = String(text ?? '').replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; continue; }
    const code = s.charCodeAt(i);
    if (code < 0x80) out.push(code); else out.push(...Buffer.from(c, 'utf8'));
  }
  return Uint8Array.from(out);
}

/** חלק בהודעה (Gmail API: body.data ב־base64url, וכותרות של החלק) -> טקסט */
export function decodePart(part) {
  const headers = Object.fromEntries((part?.headers ?? []).map(h => [String(h.name).toLowerCase(), String(h.value ?? '')]));
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(headers['content-type'] ?? '')?.[1] ?? null;
  const cte = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  const bytes = Buffer.from(String(part?.body?.data ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  let text = decodeBytes(bytes, charset);
  // Gmail מפענח את ה־quoted-printable בעצמו, אבל הודעה שהועברה כקובץ או נשלחה עם כותרות שגויות מגיעה לפעמים מקודדת
  if (looksQuotedPrintable(text, cte.includes('quoted-printable'))) text = decodeBytes(decodeQuotedPrintable(text), charset);
  return text;
}

// תווים בלתי נראים שמשמשים לריפוד בתבניות שיווק (preheader) ושוברים את התצוגה. ZWJ (אימוג'י) ו־RLM/LRM (כיווניות) נשארים.
const INVISIBLE = /[\u200b\u200c\u2060\ufeff\u034f\u00ad\u180e]/g;

/** ניקוי משותף: שורות ריקות, רווחים בסוף שורה, תווים בלתי נראים */
export function tidy(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/\u00a0/g, ' ')
    .split('\n').map(l => l.replace(/[ \t]+$/g, '')).map(l => (/^[\s>]*$/.test(l) && !/^>/.test(l.trim()) ? '' : l)).join('\n')
    .replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** טקסט רגיל של מייל: בלי שאריות של מערכות דיוור (<%...%>, {{...}}), בלי הפניות לתמונות פנימיות ([cid:...]) */
export function cleanPlain(text) {
  const raw = String(text ?? '');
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
  const s = String(text ?? '').trim();
  if (/^<!doctype html|^<html[\s>]/i.test(s)) return true;
  return (s.match(/<(?:html|body|div|p|br|table|tr|td|span|font|a\s|img\s|style|head|meta|ul|li|blockquote)\b[^>]*>/gi) ?? []).length >= 3;
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'form', 'fieldset', 'address', 'center', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'pre', 'hr']);
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'track', 'embed', 'param', 'keygen']);
const SKIP = new Set(['head', 'style', 'script', 'title', 'noscript', 'template', 'svg', 'xml', 'object', 'iframe', 'video', 'audio', 'canvas', 'select', 'button', 'map', 'math']);
const Q_OPEN = '\u0002q+\u0002', Q_CLOSE = '\u0002q-\u0002';

const attrOf = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
const hidden = attrs => /(?:^|\s)hidden(?:\s|=|$)/i.test(attrs) || /display\s*:\s*none|mso-hide\s*:\s*all|visibility\s*:\s*hidden/i.test(attrOf(attrs, 'style') ?? '');

/**
 * HTML -> טקסט נקי. בלי הערות, סגנונות, תוכן מוסתר ותגים; קישורים נשמרים כ"טקסט <כתובת>"; ציטוט (blockquote) הופך לשורות "> ".
 */
export function htmlToText(html) {
  const src = String(html ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  const token = /<\/?([a-zA-Z][\w:.-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>|([^<]+)|(<)/g;
  let out = '';
  let pre = 0;
  let skipTag = null, skipDepth = 0;               // תגית שכל התוכן שלה מדולג (סגנון, תסריט, תוכן מוסתר)
  const links = [];                                 // [{ href, start }]
  const nl = () => { if (!out.endsWith('\n')) out += '\n'; };
  let m;
  while ((m = token.exec(src))) {
    const [all, rawName, attrs = '', text, lt] = m;
    if (text != null || lt) {
      if (skipTag) continue;
      const t = decodeEntities(text ?? lt);
      out += pre ? t : t.replace(/[ \t\r\n\f]+/g, ' ');
      continue;
    }
    const name = rawName.toLowerCase();
    const closing = all[1] === '/';
    const selfClosing = /\/>$/.test(all) || VOID.has(name);
    if (skipTag) {
      if (name === skipTag) { if (closing) skipDepth--; else if (!selfClosing) skipDepth++; if (skipDepth <= 0) skipTag = null; }
      continue;
    }
    if (!closing && (SKIP.has(name) || /^(o|v|w):/.test(name) && name !== 'o:p' || (!selfClosing && hidden(attrs)))) {
      if (!selfClosing) { skipTag = name; skipDepth = 1; }
      continue;
    }
    if (name === 'br') { out += '\n'; continue; }
    if (name === 'hr') { nl(); out += '\n'; continue; }
    if (name === 'blockquote') { nl(); out += closing ? `${Q_CLOSE}\n` : `${Q_OPEN}\n`; continue; }
    if (name === 'pre') { nl(); pre += closing ? -1 : 1; pre = Math.max(0, pre); continue; }
    if (name === 'li') { if (!closing) { nl(); out += '• '; } else nl(); continue; }
    if (name === 'td' || name === 'th') { if (closing) out += ' '; continue; }
    if (name === 'img') continue;
    if (name === 'a') {
      if (!closing) { links.push({ href: attrOf(attrs, 'href'), start: out.length }); continue; }
      const link = links.pop();
      if (!link) continue;
      const href = String(link.href ?? '').trim();
      const label = out.slice(link.start).replace(/\s+/g, ' ').trim();
      if (/^(https?:|mailto:)/i.test(href)) {
        const bare = href.replace(/^mailto:/i, '');
        const same = label && (label === href || label === bare || href.replace(/\/$/, '').endsWith(label.replace(/^https?:\/\//, '').replace(/\/$/, '')));
        if (!label) out += href;
        else if (!same) out += ` <${href}>`;
      }
      continue;
    }
    if (BLOCK.has(name)) nl();
  }
  // ציטוטים: כל שורה בתוך blockquote מקבלת "> " לפי העומק
  const lines = [];
  let depth = 0;
  for (const raw of out.split('\n')) {
    let line = raw;
    const marker = line.includes(Q_OPEN) || line.includes(Q_CLOSE);
    while (line.includes(Q_OPEN) || line.includes(Q_CLOSE)) {
      const i = line.indexOf(Q_OPEN), j = line.indexOf(Q_CLOSE);
      if (i >= 0 && (j < 0 || i < j)) { depth++; line = line.replace(Q_OPEN, ''); } else { depth = Math.max(0, depth - 1); line = line.replace(Q_CLOSE, ''); }
    }
    const text = line.replace(/^[ \t]+|[ \t]+$/g, '');
    if (marker && !text) continue;                   // שורה שהייתה רק תחילת ציטוט או סופו
    // שורה ריקה בתוך ציטוט נשארת ריקה (המסך ממשיך את הציטוט אחריה)
    lines.push(depth && text ? `${'> '.repeat(depth)}${text}` : text);
  }
  return tidy(lines.join('\n'));
}

/**
 * הטקסט שמוצג להודעה. הטקסט הרגיל קודם (זה מה שהשולח כתב), אלא אם הוא בעצם HTML, ריק, או תקציר קצר של גרסת ה־HTML.
 */
export function bodyText(plain, html) {
  const p = plain == null ? '' : looksLikeHtml(plain) ? htmlToText(plain) : cleanPlain(plain);
  if (!html) return p;
  const h = htmlToText(html);
  if (!p.trim()) return h;
  // "This message requires HTML", או טקסט שחסרים בו רוב התוכן
  if (p.length < 160 && h.length > p.length * 3) return h;
  return p;
}
