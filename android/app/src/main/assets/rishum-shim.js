// APK 1.7.0: printing and files in the Android app. The app runs this in the site's page (Shim.kt, from WebHost.kt, when a page of the
// site is shown), never in a browser: the site's own files (public/print.mjs, ui.mjs, xlsx.mjs) stay as they are.
// A WebView does nothing on print(), and cannot download a blob: or data: link. Here:
//  - print() of the page itself (public/screens/help.mjs) prints the page: RishumNative.printPage, the app's WebView with the page's
//    print CSS, through Android's print dialog.
//  - print() of an iframe of the site (public/print.mjs, the PDF on the yeshiva's letterhead) prints that iframe only: a copy of its
//    document, with its CSS (also rules added in code), fonts and images inlined, goes to the app, which prints it in a WebView off
//    the screen.
//  - a blob: or data: link (a[download], a.click() also off the page, window.open) is read here and handed to the app in parts; the app
//    saves it in Downloads and offers what to do with it. window.rishumFiles.save(blob, name) does the same for the page (native.mjs).
// RishumNative is visible in every frame, also in another site's iframe: the calls here carry a token that only this script knows.
(() => {
  'use strict';
  if (window.__rishumShim) return;
  const B = window.RishumNative;
  if (!B || typeof B.fileBegin !== 'function') return;
  const TOKEN = '__RISHUM_TOKEN__';
  Object.defineProperty(window, '__rishumShim', { value: true });

  // ===== handing a file to the app, in parts =====
  const CHUNK = 384 * 1024;          // bytes per call (512KB of base64); a multiple of 3, so the parts join into one base64
  const dataUrl = blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  const base64 = async blob => (await dataUrl(blob)).split(',')[1] || '';

  /** meta: { purpose: 'download'|'print', name, base?, page? }; true when the app took the whole file */
  async function send(blob, meta) {
    let id = '';
    try {
      id = B.fileBegin(TOKEN, JSON.stringify({ ...meta, mime: blob.type || meta.mime || '', size: blob.size })) || '';
      if (!id) return false;          // refused: too big, too many at once, or not the site
      for (let at = 0; at < blob.size; at += CHUNK) {
        if (!B.fileChunk(TOKEN, id, await base64(blob.slice(at, at + CHUNK)))) { id = ''; return false; }   // the app dropped it
      }
      const done = B.fileEnd(TOKEN, id) === true;
      id = '';
      return done;
    } catch {
      return false;
    } finally {
      if (id) try { B.fileAbort(TOKEN, id); } catch { /* gone */ }
    }
  }

  // ===== downloads: blob: and data: links =====
  // The site's CSP (connect-src 'self', src/server.mjs) refuses fetch() of a blob: or data: address. So the page's blob: addresses are
  // kept here with their Blob, from createObjectURL until revokeObjectURL, and a data: address is decoded here.
  const blobs = new Map();
  const createURL = URL.createObjectURL;
  const revokeURL = URL.revokeObjectURL;
  URL.createObjectURL = function (obj) {
    const u = createURL.call(URL, obj);
    if (obj instanceof Blob) blobs.set(u, obj);
    return u;
  };
  URL.revokeObjectURL = function (u) {
    blobs.delete(String(u));
    return revokeURL.call(URL, u);
  };
  function fromData(u) {
    const comma = u.indexOf(',');
    if (comma < 0) throw new Error('data');
    const head = u.slice(5, comma);
    const body = u.slice(comma + 1);
    const b64 = /;base64$/i.test(head);
    const type = head.replace(/;base64$/i, '').split(';')[0] || 'text/plain';
    const bytes = b64 ? Uint8Array.from(atob(decodeURIComponent(body)), c => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(body));
    return new Blob([bytes], { type });
  }
  /** the Blob behind a Blob, a data: address or one of the page's blob: addresses (else fetch, where the CSP allows it) */
  function blobOf(src) {
    try {
      if (src instanceof Blob) return Promise.resolve(src);
      const s = String(src);
      if (/^data:/i.test(s)) return Promise.resolve(fromData(s));
      if (blobs.has(s)) return Promise.resolve(blobs.get(s));
      return fetch(s).then(r => r.blob());
    } catch (e) { return Promise.reject(e); }
  }
  /** taken at once: a blob: link that the page revokes a moment later is already in hand */
  function download(src, name) {
    return blobOf(src).then(blob => send(blob, { purpose: 'download', name: String(name || '') })).catch(() => false);
  }
  const fileHref = a => (a && a.href && /^(blob|data):/i.test(a.href) ? a.href : null);
  const nameOf = a => a.getAttribute('download') || '';

  // a tap on such a link (or a.click() on one in the page): on window, after the page's own handlers, so one that cancels it wins
  window.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    const href = fileHref(a);
    if (!href) return;
    e.preventDefault();
    download(href, nameOf(a));
  });
  // a.click() on a link that is not in the page: its click event never reaches window
  const anchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    const href = fileHref(this);
    if (href && !this.isConnected) { download(href, nameOf(this)); return; }
    return anchorClick.call(this);
  };
  const windowOpen = window.open;
  window.open = function (url, ...rest) {
    try { if (/^(blob|data):/i.test(String(url ?? ''))) { download(String(url), ''); return null; } } catch { /* as before */ }
    return windowOpen.call(this, url, ...rest);
  };

  // ===== printing =====
  const MARK = '__rishumPrint';
  /** print() of this window (the page itself, or an iframe of the site); another site's frame refuses the change, and stays as it was */
  function patch(w) {
    try {
      if (!w || (w.print && w.print[MARK])) return;
      const print = function () { printWindow(w); };
      print[MARK] = true;
      w.print = print;
    } catch { /* another site */ }
  }
  patch(window);
  // an iframe's window is reached through these (print.mjs: frame.contentWindow.print()); a navigation in it brings a new window
  for (const prop of ['contentWindow', 'contentDocument']) {
    const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, prop);
    if (!d || !d.get) continue;
    Object.defineProperty(HTMLIFrameElement.prototype, prop, {
      ...d,
      get() {
        const v = d.get.call(this);
        try { patch(prop === 'contentWindow' ? v : v && v.defaultView); } catch { /* another site */ }
        return v;
      },
    });
  }

  const lastPrint = new WeakMap();
  function printWindow(w) {
    if (Date.now() - (lastPrint.get(w) || 0) < 2000) return;   // a double tap opens one dialog
    lastPrint.set(w, Date.now());
    let doc;
    try { doc = w.document; } catch { return; }
    const fire = type => { try { w.dispatchEvent(new w.Event(type)); } catch { /* ignored */ } };
    fire('beforeprint');
    const title = String(doc.title || document.title || '').trim();
    const page = pageSize(doc);
    if (w === window) {
      try { B.printPage(TOKEN, JSON.stringify({ title, page })); } catch { /* an older app */ }
      fire('afterprint');
      return;
    }
    let copy = null;
    try { copy = snapshot(doc); } catch { copy = null; }
    fire('afterprint');                               // print.mjs puts the page's title back on it
    if (!copy) return;
    finish(copy, doc.baseURI)
      .then(html => send(new Blob([html], { type: 'text/html' }), { purpose: 'print', name: title, base: doc.baseURI, page }))
      .catch(() => {});
  }

  /** the size of the last unnamed @page rule (print.mjs adds its own at the end): the paper the dialog starts with */
  function pageSize(doc) {
    let size = '';
    for (const sheet of [...doc.styleSheets]) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (r.type === 6 && !r.selectorText && r.style && r.style.getPropertyValue('size')) size = r.style.getPropertyValue('size').trim();
      }
    }
    return size;
  }

  const URL_RE = /url\(\s*(['"]?)(?!data:)([^'")\s]+)\1\s*\)/gi;
  const absolute = (text, base) => text.replace(URL_RE, (m, q, u) => { try { return `url("${new URL(u, base).href}")`; } catch { return m; } });

  /**
   * A copy of the document, taken now (the page may change it right after print()): what a copy does not carry is put in it, the
   * stylesheets' rules (also those added in code: insertRule), canvases as images and the values of fields; and nothing that runs.
   */
  function snapshot(doc) {
    const root = doc.documentElement.cloneNode(true);
    const css = 'link[rel~="stylesheet"], style';
    const copies = [...root.querySelectorAll(css)];
    [...doc.querySelectorAll(css)].forEach((el, i) => {
      const copy = copies[i];
      let text = null;
      try {
        const sheet = el.sheet;
        if (sheet) text = absolute([...sheet.cssRules].map(r => r.cssText).join('\n'), sheet.href || doc.baseURI);
      } catch { text = null; }
      if (!copy || text == null) return;              // another site's sheet: the link stays
      const style = doc.createElement('style');
      const media = el.getAttribute('media');
      if (media) style.setAttribute('media', media);
      style.textContent = text;
      copy.replaceWith(style);
    });
    const canvases = [...root.querySelectorAll('canvas')];
    [...doc.querySelectorAll('canvas')].forEach((c, i) => {
      try {
        const img = doc.createElement('img');
        for (const a of ['class', 'style', 'width', 'height']) if (c.hasAttribute(a)) img.setAttribute(a, c.getAttribute(a));
        img.setAttribute('src', c.toDataURL('image/png'));
        canvases[i].replaceWith(img);
      } catch { /* a tainted canvas */ }
    });
    const fields = [...root.querySelectorAll('input, textarea, select')];
    [...doc.querySelectorAll('input, textarea, select')].forEach((f, i) => {
      const copy = fields[i];
      if (!copy) return;
      if (f.tagName === 'TEXTAREA') copy.textContent = f.value;
      else if (f.tagName === 'SELECT') [...copy.options].forEach((o, j) => { if (f.options[j] && f.options[j].selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); });
      else if (f.type === 'checkbox' || f.type === 'radio') { if (f.checked) copy.setAttribute('checked', ''); else copy.removeAttribute('checked'); }
      else if (f.type !== 'password' && f.type !== 'file') copy.setAttribute('value', f.value);
    });
    root.querySelectorAll('script, noscript, iframe, frame, object, embed, base, meta[http-equiv], link:not([rel~="stylesheet"])').forEach(n => n.remove());
    for (const n of [root, ...root.querySelectorAll('*')]) {
      for (const a of [...n.attributes]) {
        if (/^on/i.test(a.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
      }
    }
    return root;
  }

  /**
   * The copy with its images, fonts and backgrounds inlined (data: addresses), from the page's own cache: the app prints it with no
   * network, also offline. Only the site's own files (and blob: ones); anything else stays as it was.
   */
  // a file the server sent without its type (the demo server sends .jpg as octet-stream): the type by the extension
  const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
    woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
  const typed = (b, abs) => {
    if (b.type && b.type !== 'application/octet-stream') return b;
    const t = TYPES[(new URL(abs).pathname.split('.').pop() || '').toLowerCase()];
    return t ? new Blob([b], { type: t }) : b;
  };

  async function finish(root, base) {
    const cache = new Map();
    const inline = url => {
      let abs;
      try { abs = new URL(url, base).href; } catch { return Promise.resolve(url); }
      if (!(abs.startsWith(location.origin + '/') || abs.startsWith('blob:'))) return Promise.resolve(url);
      if (!cache.has(abs)) {
        const got = abs.startsWith('blob:') ? blobOf(abs) : fetch(abs, { credentials: 'same-origin' }).then(r => (r.ok ? r.blob() : null));
        cache.set(abs, got
          .then(b => (b && b.size <= 8_000_000 ? dataUrl(typed(b, abs)) : url))
          .catch(() => url));
      }
      return cache.get(abs);
    };
    const inlineCss = async text => {
      const found = [...new Set([...text.matchAll(URL_RE)].map(m => m[2]))];
      const map = new Map(await Promise.all(found.map(async u => [u, await inline(u)])));
      return text.replace(URL_RE, (m, q, u) => `url("${map.get(u) || u}")`);
    };
    const jobs = [];
    for (const img of root.querySelectorAll('img')) {
      img.removeAttribute('srcset');
      img.removeAttribute('loading');
      const src = img.getAttribute('src');
      if (src && !/^data:/i.test(src)) jobs.push(inline(src).then(v => img.setAttribute('src', v)));
    }
    for (const im of root.querySelectorAll('image')) {
      for (const a of ['href', 'xlink:href']) {
        const v = im.getAttribute(a);
        if (v && !/^data:/i.test(v)) jobs.push(inline(v).then(x => im.setAttribute(a, x)));
      }
    }
    for (const style of root.querySelectorAll('style')) jobs.push(inlineCss(style.textContent).then(t => { style.textContent = t; }));
    for (const el of root.querySelectorAll('[style*="url("]')) jobs.push(inlineCss(absolute(el.getAttribute('style'), base)).then(t => el.setAttribute('style', t)));
    await Promise.all(jobs);
    return `<!doctype html>\n${root.outerHTML}`;
  }

  // ===== for the page (public/native.mjs, appSaveBlob) =====
  Object.defineProperty(window, 'rishumFiles', {
    value: Object.freeze({
      /** a file built in the page: saved in Downloads (true when the app took it) */
      save: (blob, name) => send(blob, { purpose: 'download', name: String(name || '') }),
      /** a blob: or data: address, or a Blob */
      download,
    }),
  });
})();
