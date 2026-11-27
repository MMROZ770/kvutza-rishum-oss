// Round 22, writing mail: a formatted body cleaned by a closed list of tags (also against XSS), right to left in every HTML wrapper,
// a text/plain part made from the HTML, a long subject line, drafts that keep their formatting, and the AI / MCP tools on the same route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { buildMime, encHeader, createDemoMailService, parseMessage, gmailPart, gmailMessage } from '../src/integrations/mail-service.mjs';
import { mailBodyOf } from '../src/mail.mjs';
import { mime as transportMime } from '../src/integrations/google.mjs';
import { assertLinear, assertUnder, rep } from './linear.mjs';
import { sanitizeMailHtml, htmlToPlain, textToHtml, safeHref, linkFromInput, wrapMailHtml, unwrapMailHtml, plainTextHtml, SUBJECT_MAX, MAIL_HTML_MAX } from '../public/mail-html.mjs';

// ===== helpers =====
const ALLOWED = new Set(['b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'p', 'div', 'br', 'a', 'span', 'font']);
/** every tag in the output is on the closed list, with only the allowed attribute; nothing else looks like markup */
function onlyAllowed(html, where = html) {
  const rest = html.replace(/<\/?([a-z0-9]+)((?:\s[^>]*)?)>/gi, (all, name, attrs) => {
    const tag = name.toLowerCase();
    assert.ok(ALLOWED.has(tag), `tag <${tag}> in ${JSON.stringify(where)}`);
    const a = attrs.trim();
    if (!a) return '';
    assert.ok(!all.startsWith('</'), `attributes on a closing tag: ${all}`);
    if (tag === 'a') assert.match(a, /^href="(https?:\/\/|mailto:)[^"<>\s]*"$/, `link in ${JSON.stringify(where)}`);
    else if (tag === 'span') assert.match(a, /^style="font-size:(13|18|24)px"$/, `span in ${JSON.stringify(where)}`);
    else if (tag === 'font') assert.match(a, /^size="[245]"$/, `font in ${JSON.stringify(where)}`);
    else assert.fail(`attribute on <${tag}>: ${a} (${JSON.stringify(where)})`);
    return '';
  });
  assert.ok(!/[<>]/.test(rest), `raw markup left: ${JSON.stringify(rest)} from ${JSON.stringify(where)}`);
}
/** decodes a raw message from buildMime into its headers and parts (by Content-Type) */
function parseRaw(raw) {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const [head] = text.split('\r\n\r\n');
  const parts = {};
  for (const m of text.matchAll(/Content-Type: (text\/(?:plain|html)); charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g)) parts[m[1]] = Buffer.from(m[2].replace(/\r\n/g, ''), 'base64').toString('utf8');
  return { text, head, parts };
}
const decodeWords = value => value.replace(/\r\n /g, '').replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('binary'))
  .replace(/[\s\S]+/, s => Buffer.from(s, 'binary').toString('utf8'));

async function app({ ai } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const mail = createDemoMailService([]);
  const server = createApp({ db, demo: true, cipher: internalCipher('5e'.repeat(32)), transports: demoTransports(), mail, ...(ai ? { ai } : {}) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, mail, call, login, close: async () => { server.close(); await db.close(); } };
}

// ===== the closed list =====
test('mail html: the closed list keeps the formatting of the composer and nothing else', () => {
  const html = '<div class="x" id="y" style="color:red" dir="ltr">שלום <b>מודגש</b> <strong>חזק</strong> <i>נטוי</i> <em>הדגשה</em> <u>קו</u></div>'
    + '<p onclick="x()">פסקה<br>שורה</p><ul><li>א</li><li>ב</li></ul><ol><li>1</li></ol><a href="https://example.org/a?b=1&amp;c=2" target="_blank" rel="x">קישור</a>';
  const out = sanitizeMailHtml(html);
  assert.equal(out, '<div>שלום <b>מודגש</b> <strong>חזק</strong> <i>נטוי</i> <em>הדגשה</em> <u>קו</u></div><p>פסקה<br>שורה</p><ul><li>א</li><li>ב</li></ul><ol><li>1</li></ol>'
    + '<a href="https://example.org/a?b=1&amp;c=2">קישור</a>');
  onlyAllowed(out);
  // font size: only from the fixed set, as <span style> in the e-mail and as <font size> in the editor (the site's CSP blocks inline styles)
  assert.equal(sanitizeMailHtml('<font size="5">גדול מאוד</font><font size="2">קטן</font><font size="3">רגיל</font><font size="4" color="red" face="Comic">גדול</font>'),
    '<span style="font-size:24px">גדול מאוד</span><span style="font-size:13px">קטן</span>רגיל<span style="font-size:18px">גדול</span>');
  assert.equal(sanitizeMailHtml('<span style="color:red; font-size: 20px">x</span><span style="font-size:10pt">y</span><span style="font-family:x">z</span><span style="font-size:xx-large">w</span>'),
    '<span style="font-size:18px">x</span><span style="font-size:13px">y</span>z<span style="font-size:24px">w</span>');
  assert.equal(sanitizeMailHtml('<span style="font-size:18px">x</span><font size="6">y</font>', { mode: 'editor' }), '<font size="4">x</font><font size="5">y</font>');
  // pasted content: headings and tables become lines, Google Docs' <b style="font-weight:normal"> wrapper is not bold, Word's styles go
  assert.equal(sanitizeMailHtml('<b style="font-weight:normal;" id="docs-internal-guid-1"><p>שורה</p></b>'), '<p>שורה</p>');
  assert.equal(sanitizeMailHtml('<html><head><style>p{mso-x:1}</style><title>t</title></head><body><h1>כותרת</h1><table><tr><td>א</td><td>ב</td></tr></table><o:p></o:p></body></html>'),
    '<div>כותרת</div><div><div>א ב </div></div>');
  // always well formed: an unclosed tag is closed, a stray closing tag is dropped, <li><li> closes the first item
  assert.equal(sanitizeMailHtml('<b>מודגש <i>וגם נטוי'), '<b>מודגש <i>וגם נטוי</i></b>');
  assert.equal(sanitizeMailHtml('טקסט</b></div></a>'), 'טקסט');
  assert.equal(sanitizeMailHtml('<ul><li>א<li>ב</ul>'), '<ul><li>א</li><li>ב</li></ul>');
  assert.equal(sanitizeMailHtml('<a href="https://a.example">א<a href="https://b.example">ב</a></a>'), '<a href="https://a.example/">אב</a>', 'no link inside a link');
  // text: entities decoded and escaped again; non-breaking spaces kept
  assert.equal(sanitizeMailHtml('a &lt;b&gt; &amp; c&nbsp;&nbsp;d &#1488; &unknown;'), 'a &lt;b&gt; &amp; c&nbsp;&nbsp;d א &amp;unknown;');
  // text and HTML that are only whitespace / empty
  assert.equal(sanitizeMailHtml(''), '');
  assert.equal(sanitizeMailHtml(null), '');
});

test('mail html: XSS attempts never leave markup, an event handler, a style or a dangerous link', () => {
  const attacks = [
    '<script>alert(1)</script>', '<SCRIPT SRC=//evil.example/x.js></SCRIPT>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)><script>alert(1)</script></svg>',
    '<a href="javascript:alert(1)">x</a>', '<a href="JaVaScRiPt:alert(1)">x</a>', '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>',
    '<a href="&#x6A;avascript&colon;alert(1)">x</a>', '<a href="&#106avascript:alert(1)">x</a>', '<a href="java\tscript:alert(1)">x</a>', '<a href="java\nscript:alert(1)">x</a>',
    '<a href=" \u0001javascript:alert(1)">x</a>', '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>', '<a href="vbscript:msgbox(1)">x</a>',
    '<a href="//evil.example/x">x</a>', '<a href="/relative">x</a>', '<a href="file:///etc/passwd">x</a>',
    '<a href="https://ok.example" onclick="alert(1)" style="color:red">ok</a>', '<a href="https://ok.example/&quot;onmouseover=&quot;alert(1)">x</a>',
    '<a href="https://ok.example/"onmouseover="alert(1)">x</a>', '<b onmouseover="alert(1)">b</b>', '<div style="background:url(javascript:alert(1))">d</div>',
    '<span style="font-size:expression(alert(1))">s</span>', '<span style="font-size:20px; background-image:url(javascript:alert(1))">s</span>',
    '<span style="font-size:20px&#59; behavior:url(x.htc)">s</span>', '<iframe src="https://evil.example"></iframe>', '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<object data="x.swf"></object><embed src="x.swf">', '<style>body{display:none}</style>visible', '<link rel=stylesheet href=//evil.example/x.css>',
    '<scr<script>ipt>alert(1)</script>', '<<script>script>alert(1)<</script>/script>', '<!--<script>alert(1)</script>-->', '<!--><img src=x onerror=alert(1)>-->',
    '<a/href="javascript:alert(1)">x</a>', '<form action="https://evil.example"><input name=x><button formaction=javascript:alert(1)>go</button></form>',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">', '"><img src=x onerror=alert(1)>',
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">', '<base href="javascript:alert(1)//">', '<template><script>alert(1)</script></template>',
    '<p title="a" onclick=alert(1)>x</p>', '<div onpointerenter=alert(1)>x', '<details open ontoggle=alert(1)>x</details>', '<video><source onerror=alert(1)></video>',
    '<![CDATA[<script>alert(1)</script>]]>', '<?xml version="1.0"?><x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script>', '<b <script>alert(1)</script>>x</b>',
    '<a href="https://ok.example">' + '<b>'.repeat(200) + 'deep', '<div ' + 'a='.repeat(3000) + '>slow?</div>', `<a href="https://x.example/${'a'.repeat(3000)}">long</a>`,
  ];
  for (const attack of attacks) {
    for (const mode of ['email', 'editor']) {
      const out = sanitizeMailHtml(attack, { mode });
      onlyAllowed(out, attack);
      assert.ok(!/<(?:script|style|iframe|img|svg|object|embed|meta|base|form|input|button|math|template|link)\b/i.test(out), `${attack} -> ${out}`);
      assert.ok(!/<a href="(?!https?:\/\/|mailto:)/i.test(out), `${attack} -> ${out}`);
    }
    // the text part never runs anything either: it is plain text
    assert.equal(typeof htmlToPlain(attack), 'string');
  }
  assert.ok(!sanitizeMailHtml('<script>alert(1)</script>visible').includes('alert'), 'the content of a script is dropped, not shown');
  assert.equal(sanitizeMailHtml('<style>body{display:none}</style>visible'), 'visible');
  assert.equal(sanitizeMailHtml('<a href="https://ok.example" onclick="alert(1)">ok</a>'), '<a href="https://ok.example/">ok</a>');
  assert.equal(sanitizeMailHtml('<a href="javascript:alert(1)">x</a>'), 'x', 'a bad link keeps its text and loses the link');
  // link targets
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'jav&#x09;ascript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/x', 'ftp://x.example', 'mailto:', 'https://']) assert.equal(safeHref(bad), null, bad);
  assert.equal(safeHref('https://example.org/a b'), 'https://example.org/a%20b');
  assert.equal(safeHref('MAILTO:parent@example.test'), 'mailto:parent@example.test');
  assert.equal(linkFromInput('www.example.org'), 'https://www.example.org/');
  assert.equal(linkFromInput('example.org/form?x=1'), 'https://example.org/form?x=1');
  assert.equal(linkFromInput('parent@example.test'), 'mailto:parent@example.test');
  assert.equal(linkFromInput('javascript:alert(1)'), null);
  assert.equal(linkFromInput('data:text/html,x'), null);
  assert.equal(linkFromInput('שלום'), null);
});

test('mail html: the text part made from the HTML, and plain text into the editor', () => {
  const html = '<div>שלום וברכה,</div><div><br></div><div>מצורף <b>לוח הזמנים</b>:</div><ul><li>חסידות בוקר</li><li>נגלה<ol><li>ראשון</li><li>שני</li></ol></li></ul>'
    + '<p>להרשמה <a href="https://example.org/register">לחצו כאן</a>, או כתבו ל־<a href="mailto:office@example.test">office@example.test</a>.</p><p>בברכה,&nbsp;ההנהלה</p>';
  assert.equal(htmlToPlain(html), 'שלום וברכה,\n\nמצורף לוח הזמנים:\n• חסידות בוקר\n• נגלה\n  1. ראשון\n  2. שני\n\nלהרשמה לחצו כאן <https://example.org/register>, או כתבו ל־office@example.test.\n\nבברכה, ההנהלה');
  assert.equal(htmlToPlain('first line<div>second</div><div>third<br></div>'), 'first line\nsecond\nthird');
  assert.equal(htmlToPlain('<a href="https://example.org/">example.org</a>'), 'example.org', 'a link whose text is its address is not repeated');
  assert.equal(htmlToPlain('<a href="javascript:alert(1)">x</a><script>alert(2)</script>'), 'x');
  // plain text (a reply quote, an old draft) -> editor HTML -> the same text
  const text = 'שלום,\n\n--- הנהלה, יום א ---\n> שורה <b>לא תג</b> & עוד\n>  רווחים';
  const asHtml = textToHtml(text);
  onlyAllowed(asHtml);
  assert.ok(asHtml.includes('&lt;b&gt;לא תג&lt;/b&gt; &amp; עוד'), asHtml);
  assert.equal(htmlToPlain(asHtml), text);
});

// ===== the outgoing message =====
test('mail mime: formatted mail is multipart/alternative, right to left in every wrapper, wrapped once, with a text part', () => {
  const html = sanitizeMailHtml('<div>שלום <b>רב</b></div><ul><li>א</li></ul>');
  const text = htmlToPlain(html);
  const formatted = parseRaw(buildMime({ to: ['parent@example.test'], subject: 'בדיקה', text, html }));
  assert.match(formatted.head, /^Content-Type: multipart\/alternative; boundary="rishum_alt_[^"]+"$/m);
  assert.equal(formatted.parts['text/plain'], 'שלום רב\n• א');
  const doc = formatted.parts['text/html'];
  assert.equal(doc, wrapMailHtml(html));
  assert.match(doc, /^<!DOCTYPE html><html dir="rtl" lang="he">/);
  assert.match(doc, /<body dir="rtl" style="direction:rtl;text-align:right;/);
  assert.match(doc, /<div dir="rtl" style="direction:rtl;text-align:right;[^"]*"><div>שלום <b>רב<\/b><\/div><ul><li>א<\/li><\/ul><\/div><\/body><\/html>$/);
  assert.ok(formatted.text.indexOf('text/plain') < formatted.text.indexOf('text/html'), 'the text part first, the HTML part last (the preferred one)');
  // with attachments: multipart/mixed around the alternative part
  const mixed = parseRaw(buildMime({ to: ['parent@example.test'], subject: 'בדיקה', text, html, attachments: [{ name: 'a.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF') }] }));
  assert.match(mixed.head, /^Content-Type: multipart\/mixed; boundary="rishum_mix_/m);
  assert.match(mixed.text, /Content-Type: multipart\/alternative; boundary="rishum_alt_/);
  assert.equal(mixed.parts['text/plain'], text);
  assert.match(mixed.parts['text/html'], /<html dir="rtl"/);
  assert.match(mixed.text, /Content-Disposition: attachment; filename="a.pdf"/);
  // formatted mail is wrapped once: one document, the three right-to-left wrappers once each
  assert.equal(doc.match(/<html/g).length, 1);
  assert.equal(doc.match(/dir="rtl"/g).length, 3);
});

test('plain-text mail also goes out with a right-to-left HTML part: the text escaped, the text part exactly as written', () => {
  const text = 'שלום <script>alert(1)</script> & &amp; <b>לא מודגש</b> "מרכאות" \'גרש\'\nשורה שנייה  עם רווחים\n\nhttps://example.org לא קישור';
  const html = plainTextHtml(text);
  assert.match(html, /^<!DOCTYPE html><html dir="rtl" lang="he">.*<body dir="rtl" style="direction:rtl;text-align:right;.*<div dir="rtl" style="direction:rtl;text-align:right;[^"]*white-space:pre-wrap">/);
  assert.equal(html.match(/dir="rtl"/g).length, 3);
  const inner = html.slice(html.indexOf('pre-wrap">') + 'pre-wrap">'.length, html.lastIndexOf('</div>'));
  assert.equal(inner, 'שלום &lt;script&gt;alert(1)&lt;/script&gt; &amp; &amp;amp; &lt;b&gt;לא מודגש&lt;/b&gt; &quot;מרכאות&quot; &#39;גרש&#39;<br>שורה שנייה  עם רווחים<br><br>https://example.org לא קישור');
  assert.ok(!/<(?!br>|\/?div|\/?body|\/?html|!DOCTYPE|head|\/head|meta)/.test(html), 'no tag from the text');
  assert.ok(!html.includes('<a '), 'no address becomes a link');
  // the mailbox (AI, staff bot): multipart/alternative, the text part byte for byte
  const raw = parseRaw(buildMime({ to: ['parent@example.test'], subject: 'בדיקה', text }));
  assert.match(raw.head, /^Content-Type: multipart\/alternative; boundary="rishum_alt_/m);
  assert.equal(raw.parts['text/plain'], text);
  assert.equal(Buffer.compare(Buffer.from(raw.parts['text/plain'], 'utf8'), Buffer.from(text, 'utf8')), 0);
  assert.equal(raw.parts['text/html'], html);
  // the general transport (reminders, codes, bulk messages, the bot's own mail): the same, and a caller's own HTML is kept as it is
  const viaTransport = parseRaw(transportMime({ to: 'parent@example.test', subject: 'תזכורת', text }));
  assert.match(viaTransport.head, /^Content-Type: multipart\/alternative; boundary="alt_/m);
  assert.equal(viaTransport.parts['text/plain'], text);
  assert.equal(viaTransport.parts['text/html'], html);
  const own = '<p dir="rtl">שלום <a href="tel:+19295550123">לחיוג</a></p>';
  assert.equal(parseRaw(transportMime({ to: 'parent@example.test', subject: 'x', text: 'שלום', html: own })).parts['text/html'], own);
  const withFile = parseRaw(transportMime({ to: 'parent@example.test', subject: 'x', text, attachments: [{ name: 'a.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF') }] }));
  assert.equal(withFile.parts['text/plain'], text);
  assert.equal(withFile.parts['text/html'], html);
  // an empty html from a caller is no HTML: the text's own right-to-left part goes instead of an empty one
  assert.equal(parseRaw(transportMime({ to: 'parent@example.test', subject: 'x', text, html: '' })).parts['text/html'], html);
});

test('the text part of a big formatted mail is not cut a second time (cleaned HTML may be longer than the limit on what a client sends)', () => {
  const raw = '<font size=2>x</font>'.repeat(Math.floor(290_000 / 21));
  const html = sanitizeMailHtml(raw);
  assert.ok(html.length > MAIL_HTML_MAX, 'the cleaned HTML is longer than the raw limit');
  assert.equal(htmlToPlain(html).length, Math.floor(290_000 / 21));
});

test('mail html runs in linear time: adversarial input never stalls the server (300K against 75K, test/linear.mjs)', { timeout: 600_000 }, () => {
  const inputs = {
    'unclosed tags': n => rep('<a x', n), comparisons: n => rep('a<b && c<d ', n), 'only <': n => rep('<', n), 'tag starts': n => rep('<a ', n),
    'long unquoted attrs': n => `<a ${rep('x=y ', n)}`, 'one long unquoted value': n => `<a href=${rep('x', n)}`, 'unclosed quotes': n => rep('<a x="', n),
    'many nbsp': n => `<div>a${rep('&nbsp;', n)}a</div>`, 'spaces in a link': n => `<a href="https://a${rep(' ', n)}b">x</a>`, 'deep nesting': n => rep('<b>', n),
    'entity starts': n => rep('&#', n), 'many tags': n => rep('<b>x</b>', n), 'long style': n => `<span style="${rep('; ', n)}font-size:20px">x</span>`,
  };
  const fns = { sanitize: x => sanitizeMailHtml(x), editor: x => sanitizeMailHtml(x, { mode: 'editor' }), 'text part': x => htmlToPlain(x),
    body: x => { try { mailBodyOf({ html: x }); } catch (e) { if (e.status !== 413) throw e; } } };
  for (const [name, make] of Object.entries(inputs)) for (const [fn, run] of Object.entries(fns)) assertLinear(`${name} / ${fn}`, make, run);
  assertLinear('plainTextHtml', n => rep('<&>', n), x => plainTextHtml(x));
  assertUnder('safeHref and linkFromInput on long input', () => { safeHref(`a${' '.repeat(8000)}a`); linkFromInput(`a@${'a.'.repeat(1000)} `); }, 5000);
});

test('a link that cannot be decoded (mailto:a@b%E0) is dropped and its text kept, never an error', () => {
  assert.equal(safeHref('mailto:a@b%E0'), null);
  assert.equal(sanitizeMailHtml('<a href="mailto:a@b%E0">כתבו לנו</a> ועוד'), 'כתבו לנו ועוד');
  assert.equal(htmlToPlain('<a href="mailto:a@b%E0">כתבו לנו</a>'), 'כתבו לנו');
  const draft = parseMessage(gmailMessage({ id: 'd2', from: 'הנהלה <hanhala@example.test>', subject: 'טיוטה', at: Date.now(), labels: ['DRAFT'],
    parts: [gmailPart('text/plain', 'כתבו לנו'), gmailPart('text/html', wrapMailHtml('<a href="mailto:a@b%E0">כתבו לנו</a>'))] }));
  assert.equal(draft.html, 'כתבו לנו');
});

test('mail mime: a long Hebrew subject is folded into encoded words within the header limits', () => {
  const subject = 'שלום רב להורים היקרים, '.repeat(30).slice(0, SUBJECT_MAX);
  assert.equal(subject.length, SUBJECT_MAX);
  const folded = encHeader(subject);
  for (const line of `Subject: ${folded}`.split('\r\n')) assert.ok(line.length <= 998, 'a header line is at most 998 characters');
  for (const word of folded.split('\r\n ')) assert.ok(word.length <= 75, `an encoded word is at most 75 characters (${word.length})`);
  assert.equal(decodeWords(folded), subject);
  const raw = parseRaw(buildMime({ to: ['a@example.test'], subject, text: 'x' }));
  assert.equal(decodeWords(/^Subject: ((?:.*)(?:\r\n .*)*)/m.exec(raw.text)[1]), subject);
  assert.equal(encHeader('Plain ASCII subject'), 'Plain ASCII subject');
  assert.equal(decodeWords(encHeader('😀'.repeat(40))), '😀'.repeat(40), 'never splits a character');
});

test('mail body of a request: HTML is cleaned and gives the text; text alone works as before; empty HTML falls back to the text', () => {
  assert.deepEqual(mailBodyOf({ text: 'רק טקסט' }), { text: 'רק טקסט', html: null });
  const r = mailBodyOf({ html: '<p onclick="x">שלום <b>רב</b><script>alert(1)</script></p>', text: 'מה שהדפדפן שלח' });
  assert.deepEqual(r, { html: '<p>שלום <b>רב</b></p>', text: 'שלום רב' }, 'the text part is made from the cleaned HTML, not taken from the client');
  assert.deepEqual(mailBodyOf({ html: '<div><br></div>', text: 'גיבוי' }), { text: 'גיבוי', html: null });
  assert.throws(() => mailBodyOf({ html: 'x'.repeat(MAIL_HTML_MAX + 1) }), e => e.status === 413);
});

// ===== the routes =====
test('POST /api/mail/send: formatted mail goes out cleaned, right to left and with a text part; same permission as before', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const send = (extra, who = 'admin') => t.call('POST', '/api/mail/send', { account: 'hanhala', to: ['parent@example.test'], subject: 'עדכון', idempotencyKey: crypto.randomUUID(), ...extra }, who);
    const ok = await send({ html: '<div>שלום <b>רב</b> <a href="https://example.org/x" onclick="steal()">טופס</a></div><ol><li>אחת</li><li>שתיים</li></ol><img src=x onerror=alert(1)><script>alert(1)</script>', text: 'ignored' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const sent = t.mail.sent.at(-1);
    assert.equal(sent.html, '<div>שלום <b>רב</b> <a href="https://example.org/x">טופס</a></div><ol><li>אחת</li><li>שתיים</li></ol>');
    assert.equal(sent.text, 'שלום רב טופס <https://example.org/x>\n1. אחת\n2. שתיים');
    onlyAllowed(sent.html);
    const raw = parseRaw(buildMime(sent));
    assert.match(raw.parts['text/html'], /<html dir="rtl"[\s\S]*<body dir="rtl"[\s\S]*<div dir="rtl" style="direction:rtl;text-align:right/);
    assert.equal(raw.parts['text/plain'], sent.text);
    const audit = (await t.db.query("SELECT after FROM audit_log WHERE action = 'mail.send' ORDER BY id DESC LIMIT 1")).rows[0].after;
    assert.equal((typeof audit === 'string' ? JSON.parse(audit) : audit).formatted, true);
    // the sent message in the thread is shown as text (the screen never renders mail HTML)
    const thread = (await t.call('GET', `/api/mail/thread?account=hanhala&id=${ok.body.threadId}`)).body;
    assert.equal(thread.messages.at(-1).text, sent.text);
    // plain text still works as before
    assert.equal((await send({ text: 'טקסט רגיל' })).status, 200);
    assert.equal(t.mail.sent.at(-1).html, undefined);
    assert.equal(t.mail.sent.at(-1).text, 'טקסט רגיל');
    // empty: no text and HTML with nothing in it
    assert.equal((await send({ html: '<div><br></div><script>x</script>' })).status, 400);
    // a long subject: up to 500 characters
    const long = 'א'.repeat(600);
    assert.equal((await send({ subject: long, html: '<b>x</b>' })).status, 200);
    assert.equal(t.mail.sent.at(-1).subject, 'א'.repeat(SUBJECT_MAX));
    assert.equal((await send({ html: 'x'.repeat(MAIL_HTML_MAX + 1) })).status, 413);
    // a link that cannot be decoded: dropped, its text kept (not a 500), in a send and in a draft
    assert.equal((await send({ html: '<a href="mailto:a@b%E0">כתבו לנו</a>' })).status, 200);
    assert.equal(t.mail.sent.at(-1).html, 'כתבו לנו');
    assert.equal((await t.call('POST', '/api/mail/draft', { account: 'hanhala', to: ['parent@example.test'], subject: 'ט', html: '<a href="mailto:a@b%E0">כתבו לנו</a>' })).status, 200);
    // adversarial HTML is answered (the cleaning is linear: its timing is checked in the test above), not after minutes
    for (const html of ['<a x'.repeat(75_000), 'a<b && c<d '.repeat(27_000), '<'.repeat(MAIL_HTML_MAX), '<a '.repeat(100_000)]) {
      const start = performance.now();
      const r = await send({ html });
      assert.ok([200, 413].includes(r.status), `${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
      assert.ok(performance.now() - start < 20_000, `answered in ${Math.round(performance.now() - start)}ms`);
    }
    // without mail.send: refused, formatted or not
    await t.login('registrar');
    assert.equal((await send({ html: '<b>x</b>' }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('mail drafts keep their formatting: saved cleaned, and the draft message comes back with html for editing', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const saved = await t.call('POST', '/api/mail/draft', { account: 'hanhala', to: ['parent@example.test'], subject: 'טיוטה', html: '<p>שלום <u>רב</u></p><div onmouseover="x">ועוד</div><iframe src="https://evil.example"></iframe>' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const thread = (await t.call('GET', `/api/mail/thread?account=hanhala&id=${saved.body.threadId}`)).body;
    const m = thread.messages[0];
    assert.equal(m.html, '<p>שלום <u>רב</u></p><div>ועוד</div>');
    assert.equal(m.text, 'שלום רב\n\nועוד');
  } finally { await t.close(); }
  // Gmail: only a message with the DRAFT label carries html (cleaned); any other message is text only, as before
  const html = '<html><head><meta charset="utf-8"></head><body dir="rtl"><div dir="rtl" style="direction:rtl">שלום <b>רב</b><img src=x onerror=alert(1)></div></body></html>';
  const draft = parseMessage(gmailMessage({ id: 'd1', from: 'הנהלה <hanhala@example.test>', subject: 'טיוטה', at: Date.now(), labels: ['DRAFT'], parts: [gmailPart('text/plain', 'שלום רב'), gmailPart('text/html', html)] }));
  assert.equal(draft.html, '<div>שלום <b>רב</b></div>');
  const inbox = parseMessage(gmailMessage({ id: 'm1', from: 'הורה <p@example.test>', subject: 'נכנס', at: Date.now(), parts: [gmailPart('text/plain', 'שלום רב'), gmailPart('text/html', html)] }));
  assert.equal(inbox.html, undefined);
  // a draft saved from here comes back without our wrapping, so saving it again and again never adds another <div>
  let body = '<p>שלום <b>רב</b></p>';
  for (let i = 0; i < 3; i++) {
    const back = parseMessage(gmailMessage({ id: `d${i}`, from: 'הנהלה <hanhala@example.test>', subject: 'טיוטה', at: Date.now(), labels: ['DRAFT'], parts: [gmailPart('text/plain', 'x'), gmailPart('text/html', wrapMailHtml(body))] }));
    assert.equal(back.html, '<p>שלום <b>רב</b></p>', `round ${i}`);
    body = back.html;
  }
  assert.equal(unwrapMailHtml(plainTextHtml('שורה\nשנייה')), 'שורה<br>שנייה', 'a plain-text draft too');
  assert.equal(unwrapMailHtml('<div>edited in Gmail</div>'), '<div>edited in Gmail</div>');
});

/** a model that calls the next queued tool once, then answers in text */
function fakeAi() {
  const queue = [];
  return { queue, configured: true, demo: false, errorText: () => 'תקלה',
    async run({ messages }) {
      const last = messages.at(-1);
      if (typeof last.content === 'string' && queue.length) { const next = queue.shift(); return { stop_reason: 'tool_use', usage: {}, content: [{ type: 'tool_use', id: `tu-${queue.length}`, name: next.name, input: next.input }] }; }
      return { stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: 'ממתין לאישורך.' }] };
    } };
}
const events = res => String(res.body).split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));

test('AI assistant: a formatted e-mail proposal is cleaned the same way; the card shows its text; fixing the text sends plain text', async () => {
  const ai = fakeAi();
  const t = await app({ ai });
  try {
    await t.login('admin');
    const s = (await t.db.query(`SELECT s.id, f.father_email FROM students s JOIN student_families sf ON sf.student_id = s.id JOIN families f ON f.id = sf.family_id
      WHERE f.father_email IS NOT NULL ORDER BY s.id LIMIT 1`)).rows[0];
    const ask = async input => { ai.queue.push({ name: 'propose_message', input }); return events(await t.call('POST', '/api/ai/chat', { message: 'שלח מייל' })).find(e => e.type === 'action').action; };
    const html = '<p>שלום <b>רב</b></p><ul><li>א</li><li>ב</li></ul><a href="javascript:alert(1)">לחצו</a><script>alert(1)</script>';
    const card = await ask({ student_id: s.id, channel: 'email', recipient: 'father', subject: 'עדכון מהישיבה', text: 'גרסה אחרת', html });
    assert.equal(card.status, 'pending');
    assert.equal(card.text, 'שלום רב\n\n• א\n• ב\nלחצו', 'the card shows the text of the cleaned HTML');
    assert.ok(card.fields?.some(([k]) => k === 'עיצוב'), 'the card says the mail goes formatted');
    // approved as it is (the card sends its text back unchanged): goes formatted
    const ok = await t.call('POST', '/api/ai/action', { id: card.id, approve: true, text: card.text, subject: card.subject });
    assert.equal(ok.body.status, 'done', JSON.stringify(ok.body));
    let sent = t.mail.sent.at(-1);
    assert.deepEqual(sent.to, [s.father_email]);
    assert.equal(sent.html, '<p>שלום <b>רב</b></p><ul><li>א</li><li>ב</li></ul>לחצו');
    assert.equal(sent.text, card.text);
    // the text fixed on the card: sent as that text, without the (no longer matching) formatting
    const card2 = await ask({ student_id: s.id, channel: 'email', recipient: 'father', subject: 'עדכון', text: 'x', html: '<b>מעוצב</b>' });
    assert.equal((await t.call('POST', '/api/ai/action', { id: card2.id, approve: true, text: 'נוסח מתוקן' })).body.status, 'done');
    sent = t.mail.sent.at(-1);
    assert.equal(sent.text, 'נוסח מתוקן');
    assert.equal(sent.html, undefined);
    // plain text proposals are as before
    const card3 = await ask({ student_id: s.id, channel: 'email', recipient: 'father', subject: 'רגיל', text: 'טקסט רגיל בלבד' });
    assert.equal(card3.fields, undefined);
    assert.equal((await t.call('POST', '/api/ai/action', { id: card3.id, approve: true, text: card3.text })).body.status, 'done');
    assert.equal(t.mail.sent.at(-1).html, undefined);
  } finally { await t.close(); }
});
