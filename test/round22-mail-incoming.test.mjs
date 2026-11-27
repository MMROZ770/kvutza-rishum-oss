// Round 22, incoming mail: anyone in the world can send the mailbox a message, so every decoder of it runs in linear time.
// The text it gives for typical mails is exactly the text of the old decoder (test/fixtures/mail-text-before.mjs), and every
// function that reads an incoming mail answers 300K characters of adversarial input in well under a second.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as before from './fixtures/mail-text-before.mjs';
import * as after from '../src/mail-text.mjs';
import { MAIL_TEXT_MAX, TRUNCATED } from '../src/mail-text.mjs';
import { linkTokens, mailSegments } from '../public/mail-format.mjs';
import * as formatBefore from './fixtures/mail-format-before.mjs';
import { assertLinear, assertUnder, rep } from './linear.mjs';
import { sanitizeMailHtml, htmlToPlain } from '../public/mail-html.mjs';
import { parseAddresses, parseMessage, gmailPart, gmailMessage, demoTrickyThreads } from '../src/integrations/mail-service.mjs';
import { mailboxFullRecipients, emailsIn } from '../src/mail-bounces.mjs';
import { smsNoticePhone, intlPhone } from '../src/phones.mjs';
import { smsNoticePhone as smsNoticePhoneClient } from '../public/phones.mjs';

// ===== the old versions (before round 22), for the comparison =====
const oldParseAddresses = value => {
  const out = [];
  for (const part of String(value ?? '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const m = /^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/.exec(part) ?? /^\s*()([^<>\s,]+@[^<>\s,]+)\s*$/.exec(part);
    if (m) out.push({ name: (m[1] ?? '').trim(), email: m[2].toLowerCase() });
  }
  return out;
};
const oldEmails = text => [...String(text).matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map(m => m[0]);
const oldSmsNoticePhone = text => intlPhone(/(?:^|\n)\s*-?\s*Phone:\s*(\+?[\d\s().-]{7,20})/i.exec(String(text ?? ''))?.[1] ?? '');

// ===== typical mails =====
/** the text parts of a raw Gmail message, decoded */
function partsOf(raw) {
  let plain = null, html = null;
  (function walk(p) {
    if (!p) return;
    const type = String(p.mimeType ?? '').toLowerCase();
    if (type === 'text/plain' && p.body?.data && plain == null) plain = after.decodePart(p);
    else if (type === 'text/html' && p.body?.data && html == null) html = after.decodePart(p);
    for (const c of p.parts ?? []) walk(c);
  })(raw.payload);
  return { plain, html };
}
const TYPICAL_HTML = [
  '<html><body><div dir="rtl">שלום <b>רב</b></div><p>שורה שנייה</p><br></body></html>',
  '<div dir="rtl">תודה</div><div class="gmail_quote"><div class="gmail_attr">On Mon wrote:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid"><div>ראשון</div><blockquote><div>שני</div></blockquote></blockquote></div>',
  // Outlook: Word HTML, conditional comments, o:p, MsoNormal paragraphs, a signature table
  `<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]--><style><!-- p.MsoNormal {margin:0cm; font-size:11.0pt;} --></style></head>
<body lang=HE link="#0563C1" vlink="#954F72" style='word-wrap:break-word'><div class=WordSection1><p class=MsoNormal dir=RTL><span lang=HE>שלום רב,<o:p></o:p></span></p><p class=MsoNormal dir=RTL><span lang=HE><o:p>&nbsp;</o:p></span></p>
<p class=MsoNormal dir=RTL><span lang=HE>מצורף האישור, נא לאשר קבלה.<o:p></o:p></span></p><table class=MsoNormalTable border=0 cellspacing=0 cellpadding=0><tr><td style='padding:0cm'><p class=MsoNormal><b>משה כהן</b><br>טלפון: <a href="tel:+19295550123">929-555-0123</a></p></td></tr></table>
<div style='border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm'><p class=MsoNormal><b>From:</b> הנהלת הישיבה &lt;hanhala@example.test&gt;<br><b>Sent:</b> Sunday, June 21, 2026 22:23<br><b>Subject:</b> אישור</p></div></div></body></html>`,
  // Apple Mail
  '<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;" dir="auto"><div dir="rtl">שלום,</div><div dir="rtl"><br></div><div dir="rtl">נשמח לפרטים על השבת.</div><br><div><div dir="rtl">בברכה</div></div><br id="lineBreakAtBeginningOfMessage"><div><br><blockquote type="cite"><div>On 18 Nov 2026, at 10:12, הנהלה &lt;hanhala@example.test&gt; wrote:</div><br class="Apple-interchange-newline"><div><div dir="rtl">ההרשמה פתוחה.</div></div></blockquote></div></body></html>',
  // a newsletter: preheader, hidden blocks, tables, a list, a button, an inline SVG data URI (with '<' inside a quoted value), entities
  `<!doctype html><html><head><title>t</title><style>@media(max-width:600px){.x{display:block}}</style></head><body><span style="display:none!important;mso-hide:all">תקציר&nbsp;&zwnj;</span><div hidden>מוסתר</div>
<table width="100%"><tr><td><img alt="לוגו" src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10'/></svg>"><h2>עדכון שבועי</h2></td></tr><tr><td><p>לכבוד ההורים,&nbsp;&nbsp;שלום רב.</p><ul><li>יום ראשון &ndash; טיול</li><li>יום שני &mdash; מבחן</li></ul>
<p><a href="https://example.org/a?b=1&amp;c=2" style="background:#123">לפרטים</a> &middot; <a href="https://example.org/">example.org</a> &middot; <a href="mailto:office@example.org">office@example.org</a></p></td></tr></table><pre>  שורה   עם    רווחים
  ועוד</pre><hr><p>&copy; 2026 &#1488;&#x5D1;</p><script>alert(1)</script><noscript>no</noscript></body></html>`,
  '<p>תוכן <a href="https://example.org/x">קישור</a> ועוד <a href="javascript:void(0)">לא קישור</a> <a>בלי כתובת</a></p><p>סוף</p>',
  '<div>a<br/>b<br />c<img src="x.png"/>d</div><table><tr><td>1</td><td>2</td></tr><tr><th>3</th></tr></table>',
  '<html><body><P ALIGN=RIGHT><FONT FACE="Arial" SIZE=2>הודעה בתגים גדולים</FONT></P><BR><DIV>שורה</DIV></body></html>',
  '<div>2 < 3 and 5 > 4, a<b, x <= y</div><p>"מרכאות" &quot;ועוד&quot; &apos;גרש&apos; &#39;</p>',
];
const TYPICAL_PLAIN = [
  'שלום,\n\nתודה רבה על העדכון.\n\nבברכה\nמשה',
  'Hello,\r\n\r\nA community member sent you a message.\r\n\r\nMember details:\r\n- User ID: 1000001\r\n- Name: תלמיד\r\n- Phone: +19295550123\r\n- Email: N/A\r\n\r\nUnsubscribe ( <%asm_group_unsubscribe_raw_url%> ) - Unsubscribe Preferences ( <%asm_preferences_raw_url%> )',
  'תשובה קצרה\n\nOn Mon, X wrote:\n> שורה\n>> שורה מקוננת\n>\n> סוף',
  'שורה עם רווחים בסוף   \t\n\n\n\n[cid:image001.png@01D9]\nסוף',
  'This message requires HTML.',
];
const TYPICAL_ADDRESSES = ['הנהלה <hanhala@example.test>', '"Cohen, Moshe" <Moshe.Cohen@Example.test>, levi@example.test', 'a@b.c', 'undisclosed-recipients:;', '"Name" <a@b.org>, , x <y@z.org>',
  '=?UTF-8?B?16nXnNeV150=?= <a@b.c>', 'bad address', '<only@angle.org>', 'Name <not an address>', '"a" "b" <c@d.org>'];
const TYPICAL_NOTICES = ['Member details:\r\n- User ID: 1\r\n- Name: x\r\n- Phone: +19295550123\r\n- Email: N/A', '<p>Member details:<br>- Phone: +1 (929) 555-0123</p>', 'no phone here', '\n\n   - Phone: 929.555.0123\n',
  "Your message wasn't delivered to Parent.One@Example.test because the recipient's inbox is out of storage space.\n552-5.2.2 The recipient's inbox is out of storage space."];

test('incoming mail: the text of typical mails is exactly the text of the old decoder', () => {
  // the tricky demo mails (raw, as Gmail returns them): Evant notices, a newsletter, nested quotes, Outlook, quoted-printable, Windows-1255
  const raws = demoTrickyThreads([], Date.UTC(2026, 10, 18), { raw: true }).flatMap(t => t.messages);
  assert.ok(raws.length >= 7);
  for (const raw of raws) {
    const { plain, html } = partsOf(raw);
    assert.equal(after.bodyText(plain, html), before.bodyText(plain, html), raw.id);
    if (html) assert.equal(after.htmlToText(html), before.htmlToText(html), raw.id);
    assert.equal(after.decodePart(raw.payload.parts?.[0] ?? raw.payload), before.decodePart(raw.payload.parts?.[0] ?? raw.payload), raw.id);
  }
  for (const html of TYPICAL_HTML) {
    assert.equal(after.htmlToText(html), before.htmlToText(html), html.slice(0, 60));
    assert.equal(after.bodyText(null, html), before.bodyText(null, html));
    assert.equal(after.looksLikeHtml(html), before.looksLikeHtml(html));
    for (const plain of TYPICAL_PLAIN) assert.equal(after.bodyText(plain, html), before.bodyText(plain, html));
  }
  for (const plain of TYPICAL_PLAIN) {
    assert.equal(after.cleanPlain(plain), before.cleanPlain(plain));
    assert.equal(after.tidy(plain), before.tidy(plain));
    assert.equal(after.looksLikeHtml(plain), before.looksLikeHtml(plain));
    assert.equal(after.bodyText(plain, null), before.bodyText(plain, null));
  }
  for (const a of TYPICAL_ADDRESSES) assert.deepEqual(parseAddresses(a), oldParseAddresses(a), a);
  for (const n of TYPICAL_NOTICES) {
    assert.equal(smsNoticePhone(n), oldSmsNoticePhone(n), n);
    assert.equal(smsNoticePhoneClient(n), oldSmsNoticePhone(n), n);
    assert.deepEqual(emailsIn(n), oldEmails(n), n);
  }
  // a sanity check that the comparison is about real content
  assert.match(after.htmlToText(TYPICAL_HTML[4]), /עדכון שבועי[\s\S]*• יום ראשון – טיול[\s\S]*לפרטים <https:\/\/example\.org\/a\?b=1&c=2>/);
  assert.ok(!after.htmlToText(TYPICAL_HTML[4]).includes('svg'), 'the inline SVG inside a quoted value stays inside its tag');
});

test('incoming mail: random input gives the old results (the one known difference: "<" inside an attribute name or unquoted value)', () => {
  let seed = 4242;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const gen = (bits, max) => { let s = ''; for (let i = rnd(max); i > 0; i--) s += bits[rnd(bits.length)]; return s; };
  const HTML = ['<', '>', '/', '"', "'", '=', ' ', '\n', 'a', 'b', 'p', 'div', 'br', 'li', '&amp;', '&nbsp;', '<!--', '-->', '<![CDATA[', ']]>', '<!', '<?', '?>', 'style', 'hidden', 'display:none', 'href',
    'https://e.org', 'blockquote', 'pre', 'td', '\t', 'o:p', 'span', 'script', '-', ':', 'img'];
  // the old tag regex matched a tag whose attribute names or unquoted values hold '<'
  const ltInAttr = html => {
    const src = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
    const token = /<\/?([a-zA-Z][\w:.-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>|([^<]+)|(<)/g;
    for (let m; (m = token.exec(src));) if (m[1] && /</.test(m[2].replace(/"[^"]*"|'[^']*'/g, ''))) return true;
    return false;
  };
  let compared = 0;
  for (let i = 0; i < 4000; i++) {
    const html = gen(HTML, 50), plain = gen(HTML, 20);
    assert.equal(after.looksLikeHtml(html), before.looksLikeHtml(html), JSON.stringify(html));
    assert.equal(after.tidy(plain), before.tidy(plain), JSON.stringify(plain));
    if (!ltInAttr(html) && !ltInAttr(plain)) { compared++; assert.equal(after.bodyText(plain, html), before.bodyText(plain, html), JSON.stringify([plain, html])); }
    const addr = gen(['a', 'b', '@', '.', ',', '"', '<', '>', ' ', 'com', '\t', 'Name', '-'], 30);
    assert.deepEqual(parseAddresses(addr), oldParseAddresses(addr), JSON.stringify(addr));
    const text = gen(['a', '@', '.', 'b', 'co', 'm', '-', '_', '%', '+', ' ', '1', '!', 'org', '..'], 30);
    assert.deepEqual(emailsIn(text), oldEmails(text), JSON.stringify(text));
    const notice = gen(['\n', ' ', '-', 'Phone:', 'phone:', '+1', '929', '555', '0123', '(', ')', '.', 'x', '\r', '\t'], 16);
    assert.equal(smsNoticePhone(notice), oldSmsNoticePhone(notice), JSON.stringify(notice));
  }
  assert.ok(compared > 3500);
});

/** adversarial inputs of any size n (the time at n is compared with the time at n / 4, test/linear.mjs) */
const ADVERSARIAL = {
  'unclosed tags': n => rep('<a x', n), 'only <': n => rep('<', n), 'tag starts': n => rep('<a ', n), 'long unquoted attributes': n => `<a ${rep('x=y ', n)}`,
  'one long unquoted value': n => `<a href=${rep('x', n)}`, 'unclosed quotes': n => rep('<a x="', n), 'mixed quotes': n => rep(`<a x="<b y='<c z="`, n),
  'unclosed CDATA': n => rep('<![CDATA[', n), 'unclosed <!': n => rep('<!', n), 'unclosed <?': n => rep('<?', n), 'unclosed comments': n => rep('<!--', n),
  'nbsp run': n => `<div>a${rep('&nbsp;', n)}a</div>`, 'spaces in pre': n => `<pre>a${rep(' ', n)}a</pre>`, 'deep quotes': n => rep('<blockquote>', n / 2) + rep('<br>a', n / 2),
  'quote markers': n => rep('\u0002q+\u0002', n), '"<div" without ">"': n => rep('<div ', n), newlines: n => rep('\n', n), spaces: n => rep(' ', n), letters: n => rep('a', n),
  'a@a.a.a': n => `a@${rep('a.', n)}`, commas: n => rep(',', n), 'quotes and commas': n => rep('",', n), 'many @': n => rep('a@', n),
  // the output is built in pieces (out.endsWith on a growing string was quadratic), and links nest at most 8 deep
  'many <li>x': n => rep('<li>x', n), 'many <li>': n => rep('<li>', n), 'many <p>x': n => rep('<p>x', n), 'many <div>x': n => rep('<div>x', n),
  'nested links': n => rep('<a href=http://x>A', n / 2) + rep('</a>', n / 2), 'nested links, long href': n => rep('<a href=http://xxxxxxxxxxxxxxxxxxxxxxxxxxxxx>A', n / 2) + rep('</a>', n / 2),
  'many links': n => rep('<a href="http://x.org/">x</a>', n), 'amp run': n => rep('&', n), '[cid: runs': n => rep('[cid:', n), '<% runs': n => rep('<%', n),
};

test('incoming mail runs in linear time: every function that reads an incoming mail, on 300K adversarial characters', { timeout: 900_000 }, () => {
  const fns = {
    htmlToText: x => after.htmlToText(x), bodyText: x => after.bodyText(x, x), cleanPlain: x => after.cleanPlain(x), looksLikeHtml: x => after.looksLikeHtml(x),
    parseAddresses: x => parseAddresses(x), emailsIn: x => emailsIn(x), smsNoticePhone: x => smsNoticePhone(x), 'smsNoticePhone (browser copy)': x => smsNoticePhoneClient(x),
    mailboxFullRecipients: x => mailboxFullRecipients({ from: { email: 'mailer-daemon@example.test' }, subject: 'mailbox full', text: x, failedRecipients: x.slice(0, 50_000) }, []),
    // (parseMessage reads both parts: decodePart, looksLikeHtml, htmlToText, cleanPlain, tidy, bodyText, and the address headers)
    parseMessage: x => parseMessage(gmailMessage({ id: 'm', from: `${x.slice(0, 50_000)} <a@b.org>`, to: x, subject: x.slice(0, 2000), at: Date.now(), parts: [gmailPart('text/plain', x), gmailPart('text/html', x)] })),
    'htmlToPlain (outgoing text part)': x => htmlToPlain(x), 'sanitizeMailHtml (outgoing)': x => sanitizeMailHtml(x),
  };
  for (const [name, make] of Object.entries(ADVERSARIAL)) for (const [fn, run] of Object.entries(fns)) assertLinear(`${fn} / ${name}`, make, run);
});

test('incoming mail at the size limit (2M characters): nothing catastrophic (linearity is checked at 300K above)', { timeout: 900_000 }, () => {
  const M = MAIL_TEXT_MAX;
  const message = x => parseMessage(gmailMessage({ id: 'm', from: 'a@b.org', to: 'c@d.org', subject: 's', at: Date.now(), parts: [gmailPart('text/plain', x), gmailPart('text/html', x)] }));
  for (const name of ['many <li>x', 'nested links']) {
    const input = ADVERSARIAL[name](M);
    assertUnder(`htmlToText / ${name} (2M)`, () => after.htmlToText(input), 30_000);
    assertUnder(`parseMessage / ${name} (2M)`, () => message(input), 30_000);
  }
});

test('incoming mail: a big part is shown up to MAIL_TEXT_MAX characters, cut on a whole character, with a note at the end', () => {
  const tail = `\n${TRUNCATED}`;
  const huge = `<p>${'שלום '.repeat(MAIL_TEXT_MAX / 2)}</p>`;          // 5 million characters
  let decoded, text;
  assertUnder('a 5M part', () => {
    decoded = after.decodePart(gmailPart('text/html', huge));
    text = after.bodyText(null, huge);
  }, 30_000);
  assert.equal(decoded.length, MAIL_TEXT_MAX + tail.length);
  assert.ok(decoded.endsWith(tail));
  assert.ok(text.length <= MAIL_TEXT_MAX + tail.length + 2 && text.endsWith(TRUNCATED), text.slice(-30));
  assert.ok(after.bodyText(null, decoded).endsWith(TRUNCATED), 'the note of a cut HTML part survives the HTML (it is put back after it)');
  // never half of a surrogate pair at the cut
  const emoji = after.capText(`${'x'.repeat(MAIL_TEXT_MAX - 1)}😀${'y'.repeat(100)}`);
  assert.equal(emoji, `${'x'.repeat(MAIL_TEXT_MAX - 1)}${tail}`);
  // quoted-printable without a charset, its source cut right after "=E2" (the first byte of "–"): no half character is decoded,
  // so the text is not taken for Windows-1255 (which turned every "–" into Hebrew letters)
  const unit = 'abc =E2=80=93 ';
  const QP_SOURCE_MAX = MAIL_TEXT_MAX;                           // (src/mail-text.mjs) the quoted-printable read before decoding
  const pad = (((QP_SOURCE_MAX - 'abc =E2'.length) % unit.length) + unit.length) % unit.length;
  const qpSource = 'x'.repeat(pad) + unit.repeat(Math.ceil((QP_SOURCE_MAX + 100 - pad) / unit.length));
  assert.equal(qpSource.slice(QP_SOURCE_MAX - 3, QP_SOURCE_MAX), '=E2', 'the source is cut right after "=E2"');
  const part = gmailPart('text/plain', qpSource, { cte: 'quoted-printable' });
  part.headers = part.headers.map(h => (h.name.toLowerCase() === 'content-type' ? { ...h, value: 'text/plain' } : h));
  let qp;
  assertUnder('quoted-printable cut at the limit', () => { qp = after.decodePart(part); }, 15_000);
  assert.ok(!/[א-ת]/.test(qp.slice(0, 1000)), qp.slice(0, 60));
  assert.match(qp, /^x*abc – abc – /);
  assert.ok(qp.endsWith(tail) && !qp.includes('�'));
  // a part that fits is never cut and gets no note (as before)
  assert.equal(after.decodePart(gmailPart('text/plain', 'שלום')), 'שלום');
  // the deepest quote is written with at most 50 "> "
  const deep = after.htmlToText('<blockquote>'.repeat(80) + 'x');
  assert.equal(deep, `${'> '.repeat(50)}x`);
});

// ===== the mail screen (the browser): the same text as the old formatter (test/fixtures/mail-format-before.mjs), in linear time =====
test('mail screen: links and quotes are found exactly as before, in linear time, and a deep quote no longer overflows the stack', () => {
  const lines = ['ראו https://example.org/a_(b)_c). ועוד <https://example.org/x?y=1> וגם mailto: <mailto:a@b.org?subject=x>', 'כתבו ל־office@example.org, או ל־a.b-c@d.e.co.il!',
    'https://example.org/path.)]', 'אין כאן כלום', 'x@y אינה כתובת, וגם @a.bc ו־a@b.c', 'http://a.b/(x)) ו־http://a.b/((x)', '"https://example.org/q"',
    // the reviewers' lines: an e-mail address right before a web address, and the like
    'a@b.cchttp://x', 'a@b.cchttp://'.repeat(50), 'x@y.zz<http://a>b@c.dd', 'http://a@b.cc', 'mailto:a@b.cc http://x.y/(z)).', 'a@b.cc.http://q.rr', 'a@b.cc<http://'.repeat(20)];
  for (const line of lines) assert.deepEqual(linkTokens(line), formatBefore.linkTokens(line), line);
  let seed = 777;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const bits = ['http://', 'https://', 'mailto:', 'x', 'a', 'b', '.', '@', ')', '(', ',', '<', '>', ' ', '"', 'com', '-', '_', '%', '+', '!', ']', '1', 'org', '/', 'cc'];
  for (let i = 0; i < 6000; i++) {
    let line = ''; for (let k = rnd(40); k > 0; k--) line += bits[rnd(bits.length)];
    assert.deepEqual(linkTokens(line), formatBefore.linkTokens(line), JSON.stringify(line));
  }
  // quotes up to 50 levels: the same tree and history as before (typical replies, and random quote prefixes)
  const texts = ['תשובה\n\nOn Mon, X wrote:\n> שורה\n>> מקוננת\n> > > שלוש\n>\n> סוף', 'שלום\n\nבתאריך יום ב׳, 18 בנוב׳ 2026 ב-10:12 מאת הנהלה <a@b.c>:\n\n> שלום,\n> האישור התקבל.\n>\n>> מקור',
    'Hi\n\nFrom: הנהלה <a@b.c>\nSent: Sunday\nSubject: x\n\nגוף', 'רק טקסט\nבלי ציטוט', '> הכל ציטוט\n> שורה'];
  for (const t of texts) assert.deepEqual(mailSegments(t), formatBefore.mailSegments(t), t);
  for (let i = 0; i < 1500; i++) {
    const t = Array.from({ length: 1 + rnd(8) }, () => ['', '>', '> ', '>>', '> >', ' >', 'x'][rnd(7)].repeat(1 + rnd(3)) + ['', ' a', 'b', ' On x wrote:'][rnd(4)]).join('\n');
    assert.deepEqual(mailSegments(t), formatBefore.mailSegments(t), JSON.stringify(t));
  }
  // linear time at 300K, no exception
  for (const [name, make] of Object.entries({ letters: n => rep('a', n), 'trailing )': n => `http://x${rep(')', n)}`, 'many @': n => rep('a@', n), 'a@a.': n => `a@${rep('a.', n)}`,
    urls: n => rep('http://a.b/ ', n), brackets: n => rep('<http://x', n), 'dots after a url': n => `https://x.org/${rep('.', n)}`,
    'e-mail then url': n => rep('a@b.cchttp://', n), 'e-mail then <url': n => rep('a@b.cc<http://', n), 'url then e-mail': n => rep('http://x a@b.cc ', n), 'many @, long local part': n => rep('aaaaaaaaaa@', n) })) {
    assertLinear(`linkTokens ${name}`, make, line => linkTokens(line));
  }
  const linesOf = (n, line) => Array.from({ length: Math.max(1, Math.floor(n / (line.length + 1))) }, () => line).join('\n');
  const quotes = {
    '> ': n => `hi\n${rep('> ', n)}x`, 'long > line': n => `hi\n${rep('>', n)}x`, 'many quote lines': n => `hi\n${rep('>> x\n', n)}`, 'e-mail then url': n => rep('a@b.cchttp://', n),
    'lines of 50 ">"': n => linesOf(n, `${'>'.repeat(50)}x`), 'lines of 100 "> "': n => linesOf(n, `${'> '.repeat(100)}x`),
    staircase: n => Array.from({ length: Math.max(1, Math.floor(n / 200)) }, (_, i) => `${'>'.repeat(i % 400)}x`).join('\n'),
  };
  for (const [name, make] of Object.entries(quotes)) assertLinear(`mailSegments ${name}`, make, t => mailSegments(t));
  // never more than 50 levels (20,000 ">" in one line overflowed the stack)
  for (const t of [`hi\n${'>'.repeat(20_000)}x`, quotes['lines of 50 ">"'](300_000), quotes.staircase(140_000)]) {
    const seg = mailSegments(t);
    let depth = 0;
    for (let node = seg.main.find(x => x.type === 'quote') ?? seg.history?.find?.(x => x.type === 'quote'); node?.type === 'quote'; node = node.children.find(x => x.type === 'quote')) depth++;
    assert.ok(depth <= 50, `${depth} levels`);
  }
  // 2M (the largest text of a part): nothing catastrophic
  for (const [name, run] of Object.entries({ '2M ">" line': () => mailSegments(`hi\n${'>'.repeat(2_000_000)}`), '2M "> x" lines': () => mailSegments(`hi\n${rep('> x\n', 2_000_000)}`),
    '2M letters': () => mailSegments(rep('abcdefghij ', 2_000_000)), '2M web addresses': () => linkTokens(rep('http://x.org/a(b)c) ', 2_000_000)),
    '2M e-mail then url': () => linkTokens(rep('a@b.cchttp://', 2_000_000)) })) {
    assertUnder(name, run, 30_000);
  }
});

// ===== the reviewers' adversarial mails, kept so they never come back =====
test('a mail cannot bring the internal quote marker: raw or as an entity, in a link, an attribute or the text; and it is fast', () => {
  const Q = '\u0002q+\u0002', QC = '\u0002q-\u0002';
  // hiding content: a marker in a link made everything after it look quoted ("> "), folded away as history on the screen
  for (const marker of [Q, '&#2;q+&#2;', '&#x2;q+&#x02;', '&#0002;q+&#2;']) {
    const out = after.htmlToText(`<p>שלום</p><p><a href="https://x.org/${marker}" title="${marker}">קישור</a></p><p>תוכן חשוב ${marker}</p><p>סוף</p>`);
    assert.ok(!out.includes('\u0002') && !/^> /m.test(out), JSON.stringify(out));
    assert.match(out, /^שלום\nקישור <https:\/\/x\.org\/q\+>\nתוכן חשוב q\+\nסוף$/, JSON.stringify(out));
  }
  assert.equal(after.htmlToText(`<blockquote>a</blockquote>${QC}${QC}b`), '> a\nq-q-b', 'a close marker from the mail closes nothing');
  // control characters other than tab / newline / carriage return never reach the text (form feed is a space)
  assert.equal(after.htmlToText('a\u0001b\u0007c\fd&#1;e&#x1F;f'), 'abc def');
  // time: markers in a link took 68 seconds for 300K
  const message = html => parseMessage(gmailMessage({ id: 'm', from: 'a@b.org', subject: 's', at: Date.now(), parts: [gmailPart('text/html', html)] }));
  for (const [name, make] of Object.entries({ 'open markers in a link': n => `<a href="http://${rep(Q, n)}"></a>`, 'close markers in a link': n => `<a href="http://${rep(QC, n)}">x</a>`,
    'entity markers in a link': n => `<a href="http://${rep('&#2;q+&#2;', n)}"></a>`, 'markers in a title': n => `<p title="${rep(Q, n)}">x</p>`, 'raw markers in the text': n => rep(`${Q}x\n`, n) })) {
    assertLinear(`htmlToText / ${name}`, make, html => after.htmlToText(html));
    assertLinear(`parseMessage / ${name}`, make, message);
  }
});

test('links nested around the limit of 8, lists and paragraphs: linear at 300K, nothing catastrophic at 2M', { timeout: 900_000 }, () => {
  const cases = {
    '7 open + many short links': n => after.htmlToText('<a href=http://o>'.repeat(7) + rep('<a href=http://x>y</a>', n) + '</a>'.repeat(7)),
    'depth 8 + long hrefs': n => after.htmlToText('<a href=http://o>'.repeat(7) + rep(`<a href="http://${'h'.repeat(200)}">y</a>`, n) + '</a>'.repeat(7)),
    'close and reopen the top link': n => after.htmlToText('<a href=http://o>'.repeat(8) + rep('</a><a href=http://x>y', n)),
    'many unclosed links + many closes': n => after.htmlToText(rep('<a href=http://x>A', n / 2) + rep('</a>B', n / 2)),
    'htmlToPlain nested <a>': n => htmlToPlain(rep('<a href="http://x">A', n / 2) + rep('</a>', n / 2)),
    'htmlToPlain nested ul': n => htmlToPlain(rep('<ul>', n / 2) + rep('<li>x', n / 2)),
    'htmlToPlain <p><p><p>': n => htmlToPlain(rep('<p>', n)), 'htmlToPlain <p>x': n => htmlToPlain(rep('<p>x', n)), 'htmlToPlain <div><br>': n => htmlToPlain(rep('<div><br>', n)),
  };
  // (the input is built inside run here: building it is linear too, and it keeps the cases short to read)
  for (const [name, run] of Object.entries(cases)) assertLinear(name, n => n, run);
  for (const [name, run] of Object.entries(cases)) assertUnder(`${name} (2M)`, () => run(2_000_000), 30_000);
});

test('quoted-printable: one pass, the note on every cut (of the source or of the text), never half a character, and fast', () => {
  const tail = `\n${TRUNCATED}`;
  const part = (body, ct = 'text/plain', cte = 'quoted-printable') => ({ headers: [{ name: 'Content-Type', value: ct }, { name: 'Content-Transfer-Encoding', value: cte }], body: { data: Buffer.from(body, 'utf8').toString('base64url') } });
  // (each one under a wide ceiling; the decoder's linearity is checked at the end)
  const timed = (label, f) => { let r; assertUnder(label, () => { r = f(); }, 15_000); return r; };
  // the source is cut and the decoded text is shorter than MAIL_TEXT_MAX: the note is still there
  const heb = '=D7=A9=D7=9C=D7=95=D7=9D ';                  // "שלום "
  for (const ct of ['text/plain', 'text/plain; charset=utf-8']) {
    const t = timed(`hebrew 6.5M ${ct}`, () => after.decodePart(part(heb.repeat(Math.ceil(6_500_000 / heb.length)), ct)));
    assert.ok(t.length < MAIL_TEXT_MAX && t.endsWith(tail) && !t.includes('�') && t.startsWith('שלום שלום'), `${t.length} ${t.slice(-30)}`);
  }
  const ascii = timed('ascii 6.5M with soft breaks', () => after.decodePart(part(('abcdefghij=\r\n'.repeat(10) + '=41=42\r\n').repeat(Math.ceil(6_500_000 / 138)))));
  assert.ok(ascii.endsWith(tail) && !ascii.includes('=') && ascii.startsWith('abcdefghijabcdefghij'));      // (its hard line breaks stay)
  const dash = timed('all =E2=80=93 6.5M', () => after.decodePart(part('=E2=80=93'.repeat(Math.ceil(6_500_000 / 9)))));
  assert.ok(dash.endsWith(tail) && !dash.includes('�') && !/[א-ת]/.test(dash.slice(0, -tail.length)));      // (the note itself is Hebrew)
  // the cut lands inside "=XX", inside a 3-byte and a 4-byte character, and inside a soft break: never "�", never Windows-1255
  for (let shift = 0; shift < 9; shift++) {
    const r = after.decodePart(part('x'.repeat(shift) + '=E2=80=93'.repeat(Math.ceil((MAIL_TEXT_MAX + 20) / 9))));
    assert.ok(!r.includes('�') && !/[א-ת]/.test(r.slice(0, 100)) && r.endsWith(tail), `dash shift ${shift}`);
  }
  for (let shift = 0; shift < 12; shift++) {
    const r = after.decodePart(part('x'.repeat(shift) + '=F0=9F=98=80'.repeat(Math.ceil((MAIL_TEXT_MAX + 20) / 12))));
    assert.ok(!r.includes('�') && r.endsWith(tail), `emoji shift ${shift}`);
  }
  for (let shift = 0; shift < 4; shift++) {
    const r = after.decodePart(part('x'.repeat(shift) + 'ab=\r\n'.repeat(Math.ceil((MAIL_TEXT_MAX + 20) / 5)) + '=41=41'));
    assert.ok(!/[=\r]/.test(r.slice(0, -tail.length)) && r.endsWith(tail), `soft break shift ${shift}`);
  }
  // not quoted-printable: the note only when something was cut
  for (const [extra, cut] of [[0, false], [1, false], [15, false], [16, true]]) {
    const r = after.decodePart(part('y'.repeat(MAIL_TEXT_MAX + extra), 'text/plain; charset=utf-8', '7bit'));
    assert.equal(r.endsWith(tail), cut, `MAX+${extra}`);
  }
  // decoding speed: raw Hebrew in a part that says quoted-printable (4 seconds for 6M before), "=" signs, "=G", all-escaped text
  const qpLinear = { size: 6_000_000, ceiling: 20_000 };
  assertLinear('raw Hebrew, declared QP', n => part(`=41=41${rep('ש', n)}`), p => after.decodePart(p), qpLinear);
  assertLinear('"=" signs, declared QP', n => part(`=41=41${rep('=', n)}`), p => after.decodePart(p), qpLinear);
  assertLinear('"=G", declared QP', n => part(`=41=41${rep('=G', n)}`), p => after.decodePart(p), qpLinear);
  assertLinear('all "=E2=80=93"', n => part(rep('=E2=80=93', n)), p => after.decodePart(p), qpLinear);
  // the decoder itself, as before on ordinary input (lower-case hex too; an "=" that starts nothing stays)
  assert.equal(new TextDecoder().decode(after.decodeQuotedPrintable('=D7=A9=d7=9c=D7=95=D7=9D a=3Db =\r\nc =G =')), 'שלום a=b c =G =');
});
