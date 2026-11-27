// The body editor of the mail composer: bold, italic, underline, bulleted and numbered lists, a link and a font size, right to left.
// A small toolbar above the text works with a mouse, a finger and the keyboard (Ctrl+B / Ctrl+I / Ctrl+U, Ctrl+K for a link).
// Pasted or dropped HTML (Word, Google Docs, a web page) is cleaned by the same closed list the server uses (public/mail-html.mjs),
// and the server cleans everything again before it sends or saves: what the editor holds is never trusted as it is.
import { el, icon, button, toast, nextId } from './ui.mjs';
import { sanitizeMailHtml, htmlToPlain, textToHtml, linkFromInput, escapeText, FONT_SIZES } from './mail-html.mjs';

function ensureCss() {
  if (!document.getElementById('mail-editor-css')) document.head.append(el('link', { id: 'mail-editor-css', rel: 'stylesheet', href: '/mail-editor.css' }));
}

const SVG = 'http://www.w3.org/2000/svg';
/** a small line icon drawn here (icons.mjs has no list icons). Bullets and numbers are on the right, as in a Hebrew list. */
function glyph(d) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icon' })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const BULLETS = 'M3 6h12M3 12h12M3 18h12M20 6h.01M20 12h.01M20 18h.01';
const NUMBERS = 'M3 6h11M3 12h11M3 18h11M19 4v4M18 4h1M17.6 11a1.3 1.3 0 0 1 2.4.6c0 .9-2.4 1.6-2.4 2.4H20M17.6 16.4h2.2l-1.2 1.4a1.1 1.1 0 1 1-1 1.7';

const SIZE_OF_FONT = new Map(FONT_SIZES.map(s => [String(s[2]), s[0]]));

/**
 * The editor. html: the starting content (cleaned here), or text: plain text (one line per row). onChange: after every change.
 * Returns { root, area, html(), text(), isEmpty(), setHtml(html), focus({ start }) }.
 */
export function mailEditor({ html = '', text = '', label = 'תוכן ההודעה', required = false, onChange } = {}) {
  ensureCss();
  const labelId = nextId('me');
  const area = el('div', { class: 'me-area me-empty', contenteditable: 'true', dir: 'rtl', role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': labelId,
    'aria-required': required ? 'true' : null, spellcheck: 'true', 'data-placeholder': 'כתיבת ההודעה…' });
  let saved = null;              // the last selection inside the editor (a tap on the toolbar or on the size list may move the focus away)
  let dragging = false;

  const inArea = node => !!node && (node === area || area.contains(node));
  const selection = () => window.getSelection();
  function remember() {
    const sel = selection();
    if (sel?.rangeCount && inArea(sel.anchorNode)) saved = sel.getRangeAt(0).cloneRange();
  }
  /** puts the focus back in the editor, on the last selection */
  function restore() {
    const sel = selection();
    const inside = !!sel?.rangeCount && inArea(sel.anchorNode);
    // (focusing the editor from outside puts the cursor at its start, so the saved selection is put back after the focus)
    if (document.activeElement !== area) area.focus({ preventScroll: true });
    if (saved && sel && !inside) { sel.removeAllRanges(); sel.addRange(saved); }
  }
  const exec = (cmd, value = null) => {
    try { document.execCommand('styleWithCSS', false, false); } catch { /* not supported: the default is tags */ }
    try { return document.execCommand(cmd, false, value); } catch { return false; }
  };
  function changed() {
    area.classList.toggle('me-empty', !area.textContent.trim() && !area.querySelector('li'));
    refresh();
    onChange?.();
  }
  function run(cmd, value = null) { restore(); exec(cmd, value); remember(); changed(); }

  // ===== the toolbar =====
  const keep = e => e.preventDefault();             // a press on a button does not take the focus (or the selection) out of the text
  const cmdButton = (cmd, label, content, keys) => el('button', { type: 'button', class: 'me-btn', 'data-cmd': cmd, 'aria-label': label, 'aria-pressed': 'false',
    title: keys ? `${label} (${keys})` : label, onpointerdown: keep, onmousedown: keep, onclick: () => run(cmd) }, content);
  const buttons = [
    cmdButton('bold', 'מודגש', el('span', { class: 'me-b', 'aria-hidden': 'true' }, 'B'), 'Ctrl+B'),
    cmdButton('italic', 'נטוי', el('span', { class: 'me-i', 'aria-hidden': 'true' }, 'I'), 'Ctrl+I'),
    cmdButton('underline', 'קו תחתון', el('span', { class: 'me-u', 'aria-hidden': 'true' }, 'U'), 'Ctrl+U'),
    cmdButton('insertUnorderedList', 'רשימה עם תבליטים', glyph(BULLETS)),
    cmdButton('insertOrderedList', 'רשימה ממוספרת', glyph(NUMBERS)),
  ];
  const linkBtn = el('button', { type: 'button', class: 'me-btn', 'aria-label': 'קישור', 'aria-pressed': 'false', 'aria-expanded': 'false', title: 'קישור (Ctrl+K)',
    onpointerdown: keep, onmousedown: keep, onclick: () => (linkRow.hidden ? openLink() : closeLink()) }, icon('link', { size: 20 }));
  const sizeSel = el('select', { class: 'input me-size', 'aria-label': 'גודל גופן', title: 'גודל גופן',
    onpointerdown: remember, onchange: e => { const s = FONT_SIZES.find(x => x[0] === e.target.value); if (s) run('fontSize', String(s[2])); } },
  FONT_SIZES.map(([key, name]) => el('option', { value: key, selected: key === 'normal' }, name)));
  const toolbar = el('div', { class: 'me-toolbar', role: 'group', 'aria-label': 'עיצוב הטקסט' },
    buttons.slice(0, 3), el('span', { class: 'me-sep', 'aria-hidden': 'true' }), buttons.slice(3), el('span', { class: 'me-sep', 'aria-hidden': 'true' }), linkBtn, sizeSel);

  /** the buttons show what applies where the cursor is */
  function refresh() {
    const sel = selection();
    if (!sel?.rangeCount || !inArea(sel.anchorNode)) return;
    for (const b of buttons) { let on = false; try { on = document.queryCommandState(b.dataset.cmd); } catch { /* unsupported */ } b.setAttribute('aria-pressed', String(!!on)); }
    linkBtn.setAttribute('aria-pressed', String(!!anchorAt(sel.anchorNode)));
    let size = '3';
    try { size = String(document.queryCommandValue('fontSize') || '3'); } catch { /* unsupported */ }
    sizeSel.value = SIZE_OF_FONT.get(size) ?? 'normal';
  }

  // ===== a link: a row under the toolbar (no pop-up window on top of the composer, and it works the same on a phone) =====
  const anchorAt = node => { for (let n = node; n && n !== area; n = n.parentNode) if (n.nodeName === 'A') return n; return null; };
  const linkInput = el('input', { type: 'text', class: 'input', dir: 'ltr', inputmode: 'url', autocomplete: 'off', placeholder: 'https://… או כתובת מייל', 'aria-label': 'כתובת הקישור' });
  const linkError = el('p', { class: 'field-error me-linkerr', role: 'alert' });
  const removeLink = button('הסרת הקישור', () => { restore(); const a = anchorAt(saved?.startContainer); if (a && saved?.collapsed) selectNode(a); exec('unlink'); closeLink(); changed(); }, { variant: 'quiet', size: 'sm' });
  const linkRow = el('div', { class: 'me-linkrow', hidden: true },
    linkInput, button('הוספה', () => applyLink(), { variant: 'primary', size: 'sm' }), removeLink, button('ביטול', () => closeLink(), { variant: 'quiet', size: 'sm' }), linkError);
  function selectNode(node) { const r = document.createRange(); r.selectNodeContents(node); const sel = selection(); sel.removeAllRanges(); sel.addRange(r); saved = r.cloneRange(); }
  function openLink() {
    remember();
    const a = anchorAt(saved?.startContainer);
    linkInput.value = a ? a.getAttribute('href') ?? '' : '';
    removeLink.hidden = !a;
    linkError.textContent = '';
    linkRow.hidden = false;
    linkBtn.setAttribute('aria-expanded', 'true');
    linkInput.focus();
  }
  function closeLink() { linkRow.hidden = true; linkBtn.setAttribute('aria-expanded', 'false'); restore(); }
  function applyLink() {
    const href = linkFromInput(linkInput.value);
    if (!href) { linkError.textContent = 'כתובת לא תקינה. כותבים כתובת אתר (למשל www.example.org) או כתובת מייל.'; linkInput.focus(); return; }
    restore();
    const a = anchorAt(saved?.startContainer);
    if (a && saved?.collapsed) selectNode(a);
    const sel = selection();
    // nothing selected: the address as the user typed it becomes the link text
    if (!sel.rangeCount || sel.getRangeAt(0).collapsed) exec('insertHTML', `<a href="${escapeText(href).replace(/"/g, '&quot;')}">${escapeText(linkInput.value.trim().replace(/^mailto:/i, ''))}</a>&nbsp;`);
    else exec('createLink', href);
    remember();
    linkRow.hidden = true;
    linkBtn.setAttribute('aria-expanded', 'false');
    area.focus({ preventScroll: true });
    changed();
  }
  linkInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); applyLink(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLink(); }     // closes the row, not the whole composer
  });

  // ===== typing, keys, paste and drop =====
  area.addEventListener('input', changed);
  area.addEventListener('keyup', () => { remember(); refresh(); });
  area.addEventListener('mouseup', () => { remember(); refresh(); });
  area.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    // by the physical key, so it works with a Hebrew keyboard layout too
    const cmd = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' }[e.code];
    if (cmd) { e.preventDefault(); run(cmd); return; }
    if (e.code === 'KeyK') { e.preventDefault(); openLink(); }
  });
  const onSelection = () => { if (!area.isConnected) { document.removeEventListener('selectionchange', onSelection); return; } remember(); refresh(); };
  document.addEventListener('selectionchange', onSelection);
  area.addEventListener('paste', e => {
    const dt = e.clipboardData;
    if (!dt) return;
    const pastedHtml = dt.getData('text/html'), pastedText = dt.getData('text/plain');
    e.preventDefault();
    if (pastedHtml) exec('insertHTML', sanitizeMailHtml(pastedHtml, { mode: 'editor' }) || escapeText(pastedText));
    else if (pastedText) exec('insertText', pastedText);
    else if (dt.files?.length) toast('תמונה או קובץ מצרפים בשדה "קבצים מצורפים", מתחת להודעה.', { kind: 'error' });
    changed();
  });
  area.addEventListener('dragstart', () => { dragging = true; });
  area.addEventListener('dragend', () => { dragging = false; });
  area.addEventListener('drop', e => {
    const dt = e.dataTransfer;
    if (!dt || dragging) return;                    // moving text inside the editor: the browser does it
    if (dt.files?.length) { e.preventDefault(); toast('תמונה או קובץ מצרפים בשדה "קבצים מצורפים", מתחת להודעה.', { kind: 'error' }); return; }
    const dropped = dt.getData('text/html');
    if (!dropped) return;                           // plain text: the browser inserts it as text
    e.preventDefault();
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY)
      ?? (p => { if (!p) return null; const r = document.createRange(); r.setStart(p.offsetNode, p.offset); return r; })(document.caretPositionFromPoint?.(e.clientX, e.clientY));
    area.focus({ preventScroll: true });
    if (at && inArea(at.startContainer)) { const sel = selection(); sel.removeAllRanges(); sel.addRange(at); }
    exec('insertHTML', sanitizeMailHtml(dropped, { mode: 'editor' }));
    changed();
  });

  const set = value => { area.innerHTML = sanitizeMailHtml(value, { mode: 'editor' }); area.classList.toggle('me-empty', !area.textContent.trim() && !area.querySelector('li')); };
  set(html || (text ? textToHtml(text) : ''));

  const root = el('div', { class: 'field me-field' },
    el('span', { class: 'me-label', id: labelId }, label, required ? el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    el('div', { class: 'me' }, toolbar, linkRow, area));
  return {
    root, area,
    html: () => area.innerHTML,
    text: () => htmlToPlain(area.innerHTML),
    isEmpty: () => !htmlToPlain(area.innerHTML).trim(),
    setHtml: value => { set(value); changed(); },
    /** start: the cursor at the beginning (a reply: the quoted message is below) */
    focus: ({ start = false } = {}) => {
      area.focus();
      if (!start) return;
      const r = document.createRange(); r.setStart(area, 0); r.collapse(true);
      const sel = selection(); sel.removeAllRanges(); sel.addRange(r); saved = r.cloneRange();
      area.scrollTop = 0;
    },
  };
}
