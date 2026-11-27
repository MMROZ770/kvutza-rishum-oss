// מבנה של גוף מייל לתצוגה (בלי DOM, כדי שאפשר לבדוק אותו גם בשרת):
// מה שהשולח כתב עכשיו, וההיסטוריה המצוטטת (שורות "> ", "בתאריך ... כתב:", גוש From/Sent של Outlook) שמקופלת כברירת מחדל.
// קישורים בכל שורה מזוהים כאסימונים: כתובת אינטרנט, כתובת בסוגריים משולשים, וכתובת מייל.

const ATTRIBUTION = [
  /^\s*‫?בתאריך\s.{4,200}:\s*$/,                             // Gmail בעברית: "בתאריך יום ב׳, 18 בנוב׳ 2026 ב-10:12 מאת ...:"
  /^\s*on\s.{4,240}\swrote:\s*$/i,                                // Gmail באנגלית
  /^.{2,200}\s(?:wrote|כתב|כתבה|כתבו):\s*$/i,
  /^\s*le\s.{4,200}\sa\sécrit\s?:\s*$/i, /^\s*am\s.{4,200}\sschrieb.{0,60}:\s*$/i,
];
const OUTLOOK_FROM = /^\s*\*?(?:from|מאת)\s*:\*?\s+\S/i;
const OUTLOOK_DATE = /^\s*\*?(?:sent|date|נשלח|תאריך)\s*:\*?\s/i;
const SEPARATOR = /^\s*(?:-{3,}\s*(?:original message|הודעה מקורית)\s*-{3,}|_{20,})\s*$/i;
const FORWARD = /^\s*(?:-{3,}\s*(?:forwarded message|הודעה שהועברה|הודעה מועברת)\s*-{3,}|begin forwarded message:)\s*$/i;

/** JS \s */
const isWs = c => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 5760 || (c >= 8192 && c <= 8202) || c === 8232 || c === 8233 || c === 8239 || c === 8287 || c === 12288 || c === 65279;
/**
 * The quote depth of a line: the ">" at its start (as /^((?:>\s?)+)/ counted them), counted only up to atMost + 1. The callers only
 * ask "deeper than N?", and counting a whole line of 2 million ">" (in an array of matches) for every question was slow.
 */
const depthOf = (line, atMost = Infinity) => {
  let n = 0, i = 0;
  while (n <= atMost && line.charCodeAt(i) === 62) { n++; i++; if (isWs(line.charCodeAt(i))) i++; }
  return n;
};
const stripQuote = (line, n) => { let s = line; for (let i = 0; i < n; i++) s = s.replace(/^\s?>\s?/, ''); return s; };

/** quote levels shown nested; a deeper quote is shown as text inside the last level (round 22: a line of 20,000 ">" overflowed the stack) */
const QUOTE_LEVELS_MAX = 50;

/** שורות -> עץ: { type: 'text', lines } או { type: 'quote', children } לפי העומק של "> " */
export function quoteTree(lines, depth = 0, level = 0) {
  if (level >= QUOTE_LEVELS_MAX) return lines.length ? [{ type: 'text', lines }] : [];
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const d = depthOf(lines[i], depth);
    if (d > depth) {
      const start = i;
      // ציטוט נמשך כל עוד השורות מצוטטות, גם אם יש ביניהן שורה ריקה אחת שאחריה הציטוט ממשיך
      while (i < lines.length && (depthOf(lines[i], depth) > depth || (!lines[i].trim() && depthOf(lines[i + 1] ?? '', depth) > depth))) i++;
      out.push({ type: 'quote', children: quoteTree(lines.slice(start, i).map(l => (depthOf(l, depth) > depth ? stripQuote(l, 1) : l)), 0, level + 1) });
      continue;
    }
    const start = i;
    while (i < lines.length && depthOf(lines[i], depth) <= depth) i++;
    out.push({ type: 'text', lines: lines.slice(start, i) });
  }
  return out;
}

/** איפה מתחילה ההיסטוריה המצוטטת (אינדקס שורה), או -1 */
export function historyStart(lines, { forward = false } = {}) {
  if (forward) return -1;
  const fwd = lines.findIndex(l => FORWARD.test(l));
  for (let i = 0; i < lines.length; i++) {
    if (fwd >= 0 && i > fwd) return -1;                       // תוכן של הודעה שהועברה: הוא עצמו התוכן, לא מקפלים
    const line = lines[i];
    if (SEPARATOR.test(line)) return i;
    if (OUTLOOK_FROM.test(line) && lines.slice(i + 1, i + 5).some(l => OUTLOOK_DATE.test(l))) return i;
    if (ATTRIBUTION.some(re => re.test(line)) && lines.slice(i + 1, i + 4).some(l => depthOf(l, 0) > 0)) return i;
    // שורת ייחוס שנשברה לשתיים ("On ... <a@b." / "c> wrote:")
    if (i + 1 < lines.length && /\swrote:\s*$/i.test(lines[i + 1]) && /^\s*on\s/i.test(line) && lines.slice(i + 2, i + 5).some(l => depthOf(l, 0) > 0)) return i;
    if (depthOf(line, 0) > 0) return i;
  }
  return -1;
}

/**
 * הטקסט של הודעה -> { main, history }: main ו־history הם עצים (quoteTree). history הוא null כשאין מה לקפל,
 * או כשההיסטוריה היא כל ההודעה (אז היא מוצגת פתוחה).
 */
export function mailSegments(text, { forward = false } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const at = historyStart(lines, { forward });
  const before = at > 0 ? lines.slice(0, at) : lines;
  if (at <= 0 || !before.some(l => l.trim())) return { main: quoteTree(trimLines(lines)), history: null };
  return { main: quoteTree(trimLines(before)), history: quoteTree(trimLines(lines.slice(at))) };
}
const trimLines = lines => { let a = 0, b = lines.length; while (a < b && !lines[a].trim()) a++; while (b > a && !lines[b - 1].trim()) b--; return lines.slice(a, b); };

const TRAIL_CHAR = /[.,;:!?'"»”’)\]]/;
const isAlnum = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
const isLocal = c => isAlnum(c) || c === 46 || c === 95 || c === 37 || c === 43 || c === 45;           // [A-Za-z0-9._%+-]
const isDomain = c => isAlnum(c) || c === 46 || c === 45;                                              // [A-Za-z0-9.-]
const isLetter = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/**
 * The first e-mail address that starts at or after `from`, as /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ found it:
 * { index, end } or null. In linear time (round 22: that regex retried every start of a long run of letters, 3 seconds for one line).
 * `state.at` remembers the '@' signs that can never give an address, so a later call does not read them again.
 */
function nextEmail(s, from, state) {
  for (let at = s.indexOf('@', Math.max(from, state.at)); at >= 0; at = s.indexOf('@', at + 1)) {
    let seg = at;
    while (seg > from && isLocal(s.charCodeAt(seg - 1))) seg--;
    let start = seg;
    while (start < at && !isAlnum(s.charCodeAt(start))) start++;             // the address starts with a letter or a digit
    let end = state.domains.get(at);
    if (end === undefined) {
      end = -1;
      let r = at + 1;
      while (r < s.length && isDomain(s.charCodeAt(r))) r++;
      for (let p = r - 1; p >= at + 2; p--) {                                  // the last "." with two letters or more after it
        if (s.charCodeAt(p) !== 46) continue;
        let q = p + 1;
        while (q < r && isLetter(s.charCodeAt(q))) q++;
        if (q - p - 1 >= 2) { end = q; break; }
      }
      state.domains.set(at, end);
    }
    if (end < 0) { state.at = at + 1; continue; }                              // this '@' never gives an address
    if (start < at) return { index: start, end };
    // nothing that can start an address before this '@' (from here on, there never will be)
    state.at = at + 1;
  }
  return null;
}

/**
 * The first web address that starts at or after `from`, as /<((?:https?:\/\/|mailto:)[^\s<>]+)>|(https?:\/\/[^\s<>"]+)/ found it:
 * { index, end, 1: the address in <...>, 2: the bare address } or null. Every match of that regex ends where its run of address
 * characters ends, which is the same for every start inside the run: the run ends are found once and kept (`state.runs`), so
 * starting again after an e-mail address never reads to the end of the line again (round 22: that was quadratic).
 */
function nextWeb(s, from, state) {
  const runEnd = (i, quote) => {                       // the end of the run of [^\s<>] (quote: [^\s<>"]) that holds position i
    const r = quote ? state.runQ : state.run;
    if (i >= r.from && i < r.end) return r.end;
    let e = i;
    for (let c = s.charCodeAt(e); e < s.length && !isWs(c) && c !== 60 && c !== 62 && !(quote && c === 34); c = s.charCodeAt(++e));
    r.from = i; r.end = e;
    return e;
  };
  const prefix = i => (s.startsWith('http://', i) ? 7 : s.startsWith('https://', i) ? 8 : 0);
  // the next '<' and "http" not yet known to fail (a failure depends only on the position); Infinity: none left
  const find = (what, i) => { const k = s.indexOf(what, i); return k < 0 ? Infinity : k; };
  let lt = state.lt >= from ? state.lt : find('<', from);
  let ht = state.ht >= from ? state.ht : find('http', from);
  for (;;) {
    state.lt = lt; state.ht = ht;
    if (lt === Infinity && ht === Infinity) return null;
    if (lt < ht) {
      // <http://...> or <mailto:...>: the run after the prefix, then '>'
      const p = prefix(lt + 1) || (s.startsWith('mailto:', lt + 1) ? 7 : 0);
      if (p) {
        const e = runEnd(lt + 1 + p, false);
        if (e > lt + 1 + p && s.charCodeAt(e) === 62) return { index: lt, end: e + 1, 1: s.slice(lt + 1, e) };
      }
      lt = find('<', lt + 1);
    } else {
      const p = prefix(ht);
      if (p) {
        const e = runEnd(ht + p, true);
        if (e > ht + p) return { index: ht, end: e, 2: s.slice(ht, e) };
      }
      ht = find('http', ht + 1);
    }
  }
}

/** שורה -> אסימונים: { t: 'text', v } | { t: 'url', href, label, bracketed } | { t: 'email', v } */
export function linkTokens(line) {
  const out = [];
  // a web address (in <...> or not) by nextWeb, an e-mail address by nextEmail, both in linear time. At the same position the web address
  // wins, exactly as the old single regex chose between its three alternatives.
  const state = { at: 0, domains: new Map(), lt: -1, ht: -1, run: { from: 0, end: 0 }, runQ: { from: 0, end: 0 } };
  let last = 0, web, mail;
  const push = (t) => { if (t.t === 'text' && !t.v) return; const prev = out.at(-1); if (t.t === 'text' && prev?.t === 'text') prev.v += t.v; else out.push(t); };
  for (;;) {
    if (web === undefined || (web && web.index < last)) web = nextWeb(line, last, state);
    if (mail === undefined || (mail && mail.index < last)) mail = nextEmail(line, last, state);
    if (!web && !mail) break;
    if (web && (!mail || web.index <= mail.index)) {
      const m = web;
      push({ t: 'text', v: line.slice(last, m.index) });
      if (m[1]) {
        const href = m[1];
        if (/^mailto:/i.test(href)) push({ t: 'email', v: href.replace(/^mailto:/i, '').split('?')[0] });
        else push({ t: 'url', href, label: urlLabel(href), bracketed: true });
      } else {
        const full = m[2];
        // פיסוק בסוף משפט יוצא מהכתובת; סוגר שהוא חלק מהכתובת (יש לו סוגר פותח בתוכה) נשאר
        // (the brackets are counted once and updated as characters leave: counting them again each time was quadratic)
        let opens = 0, closes = 0;
        for (let i = 0; i < full.length; i++) { const c = full.charCodeAt(i); if (c === 40) opens++; else if (c === 41) closes++; }
        let end = full.length;
        while (end > 8 && TRAIL_CHAR.test(full[end - 1])) {
          if (full[end - 1] === ')') { if (opens >= closes) break; closes--; }
          end--;
        }
        const href = full.slice(0, end);
        push({ t: 'url', href, label: urlLabel(href), bracketed: false });
        if (end < full.length) push({ t: 'text', v: full.slice(end) });
      }
      last = m.end;
      web = undefined;
    } else {
      push({ t: 'text', v: line.slice(last, mail.index) });
      push({ t: 'email', v: line.slice(mail.index, mail.end) });
      last = mail.end;
      mail = undefined;
    }
  }
  push({ t: 'text', v: line.slice(last) });
  return out;
}

/** תווית קצרה לקישור: האתר, ואם יש נתיב, תחילתו */
export function urlLabel(href) {
  try {
    const u = new URL(href);
    const host = u.hostname.replace(/^www\./, '');
    const path = decodeURIComponent(u.pathname).replace(/\/$/, '');
    if (!path) return host;
    const short = `${host}${path}`;
    return short.length > 42 ? `${short.slice(0, 40)}…` : short;
  } catch { return href.length > 42 ? `${href.slice(0, 40)}…` : href; }
}

/** האם הנושא מעיד על הודעה שהועברה (אז לא מקפלים את גוש From/Sent) */
export const isForward = subject => /^\s*(?:fwd?|fw|הועבר|העברה)\s*:/i.test(String(subject ?? ''));
