// כלי DOM קטנים לאתר הציבורי. שום טקסט לא נכנס לדף כ־HTML: מחרוזות הופכות תמיד לצומתי טקסט, ועיצוב נקבע דרך CSSOM (בלי style בתוך HTML).
import { hebrewDate } from '/hebrew.mjs';

const BOOL = new Set(['hidden', 'disabled', 'checked', 'required', 'selected', 'readOnly', 'multiple', 'open']);
let counter = 0;
export const uid = (prefix = 'u') => `${prefix}${++counter}`;

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** יצירת אלמנט. style: אובייקט בלבד · onX: מאזין · value נקבע אחרי הילדים (כדי ש־select יקבל את הבחירה) */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') { for (const [p, x] of Object.entries(v)) { if (p.startsWith('--')) node.style.setProperty(p, x); else node.style[p] = x; } }
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') value = v;
    else if (BOOL.has(k)) node[k] = !!v;
    else if (k === 'for') node.htmlFor = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  append(node, children);
  if (value !== undefined) node.value = value;
  return node;
}
export const clear = node => { node.replaceChildren(); return node; };

const ICONS = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  alert: 'M12 8.5v4.5M12 16.5v.5M10.3 4.2L2.9 17a2 2 0 001.7 3h14.8a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z',
  next: 'M14.5 6l-6 6 6 6',          // בכיוון ההתקדמות בעברית (שמאלה)
  prev: 'M9.5 6l6 6-6 6',
  upload: 'M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14',
  x: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  clock: 'M12 7.5V12l3 2M12 21a9 9 0 100-18 9 9 0 000 18z',
  mail: 'M4 6.5h16v11H4zM4 7l8 6 8-6',
  phone: 'M8 3.5h8a1 1 0 011 1v15a1 1 0 01-1 1H8a1 1 0 01-1-1v-15a1 1 0 011-1zM11 17.5h2',
  file: 'M7 3.5h7l4 4v13H7zM14 3.5v4h4',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20.5a7.5 7.5 0 0115 0',
  info: 'M12 11v6M12 7.5v.5M12 21a9 9 0 100-18 9 9 0 000 18z',
  circle: 'M12 20a8 8 0 100-16 8 8 0 000 16z',
  send: 'M20 4L3.5 11l6.5 2.5L12.5 20 20 4zM10 13.5l4-4',
  plus: 'M12 5v14M5 12h14',
  lock: 'M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z',
  pen: 'M5 19l1-5L16.5 3.5l4 4L10 18l-5 1z',
};
/** אייקון קווי קטן (SVG שנבנה כאלמנטים, לא כמחרוזת) */
export function icon(name, { size = 20, className = '' } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', `icon ${className}`.trim());
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name] ?? ICONS.circle);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.8');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}

const LINK = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;
/** שורת טקסט, עם כתובות מייל וקישורים שהופכים ללחיצים (האלמנטים נבנים כאן; הטקסט עצמו נשאר טקסט) */
function linked(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const mail = !m[0].startsWith('http');
    out.push(el('a', { href: mail ? `mailto:${m[0]}` : m[0], class: 'ltr-inline', ...(mail ? {} : { target: '_blank', rel: 'noopener noreferrer' }) }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
/** טקסט של כמה שורות (פתיח של טופס, הסבר לשאלה) כפסקאות */
export const lines = (text, cls = '') => String(text ?? '').split(/\n+/).map(s => s.trim()).filter(Boolean).map(s => el('p', { class: cls || null }, linked(s)));

export function button(label, onClick, { variant = 'secondary', iconName = null, type = 'button', size = null, ariaLabel = null, busyLabel = null } = {}) {
  const text = el('span', { class: 'btn-text' }, label);
  const node = el('button', { type, class: `btn btn-${variant}${size ? ` btn-${size}` : ''}`, 'aria-label': ariaLabel }, iconName ? icon(iconName, { size: 18 }) : null, text);
  if (onClick) {
    node.addEventListener('click', async event => {
      if (node.disabled) return;
      const result = onClick(event);
      if (!(result instanceof Promise)) return;
      // פעולה שלוקחת זמן: הכפתור ננעל עד שהיא מסתיימת (אין שליחה כפולה), עם כיתוב ביניים
      node.disabled = true;
      if (busyLabel) text.textContent = busyLabel;
      try { await result; } finally { node.disabled = false; text.textContent = label; }
    });
  }
  return node;
}
export const linkButton = (label, onClick, { ariaLabel = null } = {}) => el('button', { type: 'button', class: 'link-btn', 'aria-label': ariaLabel, onclick: onClick }, label);

/** הודעה לקוראי מסך (אזור חי אחד בתחתית הדף) */
export function announce(text) {
  const live = document.getElementById('live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 50);
}

/** תיבה (הודעה, אזהרה, הדגמה) */
export const notice = (kind, ...children) => el('div', { class: `notice notice-${kind}`, role: kind === 'error' ? 'alert' : null }, children);

/** חלון קטן מעל הדף. שגיאות מוצגות בתוכו. מחזיר { node, body, close }. */
export function dialog(title, { onClose = null, wide = false } = {}) {
  const body = el('div', { class: 'dlg-body' });
  const titleId = uid('dlg');
  const node = el('dialog', { class: `dlg${wide ? ' dlg-wide' : ''}`, 'aria-labelledby': titleId });
  const close = () => { if (node.open) node.close(); };
  node.append(el('div', { class: 'dlg-head' }, el('h2', { class: 'dlg-title', id: titleId }, title),
    el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'סגירה', onclick: close }, icon('x'))), body);
  node.addEventListener('close', () => { node.remove(); onClose?.(); });
  node.addEventListener('click', event => { if (event.target === node) close(); });      // לחיצה על הרקע סוגרת
  document.body.append(node);
  node.showModal();
  return { node, body, close };
}

/** רגע (ISO) כתאריך עברי, לפי היום בניו יורק */
export function hebDay(instant) {
  const d = new Date(instant);
  if (!instant || Number.isNaN(d.getTime())) return '';
  return hebrewDate(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d));
}
export const clockTime = (d = new Date()) => d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
