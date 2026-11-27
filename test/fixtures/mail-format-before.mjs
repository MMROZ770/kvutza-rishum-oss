// The mail screen formatter as it was before round 22 (public/mail-format.mjs at commit 920eb8e). Kept only so that
// test/round22-mail-incoming.test.mjs can compare the new linear version with it. Never import it in the app.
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

const depthOf = line => { const m = /^((?:>\s?)+)/.exec(line); return m ? (m[1].match(/>/g) ?? []).length : 0; };
const stripQuote = (line, n) => { let s = line; for (let i = 0; i < n; i++) s = s.replace(/^\s?>\s?/, ''); return s; };

/** שורות -> עץ: { type: 'text', lines } או { type: 'quote', children } לפי העומק של "> " */
export function quoteTree(lines, depth = 0) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const d = depthOf(lines[i]);
    if (d > depth) {
      const start = i;
      // ציטוט נמשך כל עוד השורות מצוטטות, גם אם יש ביניהן שורה ריקה אחת שאחריה הציטוט ממשיך
      while (i < lines.length && (depthOf(lines[i]) > depth || (!lines[i].trim() && depthOf(lines[i + 1] ?? '') > depth))) i++;
      out.push({ type: 'quote', children: quoteTree(lines.slice(start, i).map(l => (depthOf(l) > depth ? stripQuote(l, 1) : l)), 0) });
      continue;
    }
    const start = i;
    while (i < lines.length && depthOf(lines[i]) <= depth) i++;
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
    if (ATTRIBUTION.some(re => re.test(line)) && lines.slice(i + 1, i + 4).some(l => depthOf(l) > 0)) return i;
    // שורת ייחוס שנשברה לשתיים ("On ... <a@b." / "c> wrote:")
    if (i + 1 < lines.length && /\swrote:\s*$/i.test(lines[i + 1]) && /^\s*on\s/i.test(line) && lines.slice(i + 2, i + 5).some(l => depthOf(l) > 0)) return i;
    if (depthOf(line) > 0) return i;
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
/** שורה -> אסימונים: { t: 'text', v } | { t: 'url', href, label, bracketed } | { t: 'email', v } */
export function linkTokens(line) {
  const out = [];
  const re = /<((?:https?:\/\/|mailto:)[^\s<>]+)>|(https?:\/\/[^\s<>"]+)|([A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
  let last = 0, m;
  const push = (t) => { if (t.t === 'text' && !t.v) return; const prev = out.at(-1); if (t.t === 'text' && prev?.t === 'text') prev.v += t.v; else out.push(t); };
  while ((m = re.exec(line))) {
    push({ t: 'text', v: line.slice(last, m.index) });
    if (m[1]) {
      const href = m[1];
      if (/^mailto:/i.test(href)) push({ t: 'email', v: href.replace(/^mailto:/i, '').split('?')[0] });
      else push({ t: 'url', href, label: urlLabel(href), bracketed: true });
    } else if (m[2]) {
      let href = m[2];
      let tail = '';
      // פיסוק בסוף משפט יוצא מהכתובת; סוגר שהוא חלק מהכתובת (יש לו סוגר פותח בתוכה) נשאר
      while (href.length > 8 && TRAIL_CHAR.test(href.at(-1))) {
        if (href.at(-1) === ')' && (href.match(/\(/g) ?? []).length >= (href.match(/\)/g) ?? []).length) break;
        tail = href.at(-1) + tail; href = href.slice(0, -1);
      }
      push({ t: 'url', href, label: urlLabel(href), bracketed: false });
      if (tail) push({ t: 'text', v: tail });
    } else push({ t: 'email', v: m[3] });
    last = m.index + m[0].length;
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
