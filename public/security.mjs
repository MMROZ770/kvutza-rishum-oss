// אבטחת החשבון בדפדפן: כניסה עם מפתח גישה (טביעת אצבע / זיהוי פנים / Windows Hello), בדיקת "אני לא רובוט" של Cloudflare,
// "החשבון שלי" (מפתחות גישה וחיבורים פעילים), וחלונית המנהל לחיבורים של משתמש (ניתוק מכל המכשירים, הסרת מפתחות, שינוי שם).
import { el, api, icon, button, field, input, dialog, confirmDialog, toast, hebrewDateTime } from './ui.mjs';

// ===== base64url <-> ArrayBuffer =====
const toBuf = s => { const b = String(s).replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(b + '='.repeat((4 - (b.length % 4)) % 4)), c => c.charCodeAt(0)).buffer; };
const toB64 = buf => { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials?.get;

const creationOptions = o => ({ ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) }, excludeCredentials: (o.excludeCredentials ?? []).map(c => ({ ...c, id: toBuf(c.id) })) });
const requestOptions = o => ({ ...o, challenge: toBuf(o.challenge), allowCredentials: (o.allowCredentials ?? []).map(c => ({ ...c, id: toBuf(c.id) })) });
function credentialJson(cred) {
  const r = cred.response;
  return { id: cred.id, rawId: toB64(cred.rawId), type: cred.type, authenticatorAttachment: cred.authenticatorAttachment ?? null,
    response: r.attestationObject
      ? { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject), transports: r.getTransports?.() ?? [] }
      : { clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature), userHandle: r.userHandle ? toB64(r.userHandle) : null } };
}

/** הודעה ברורה לשגיאות של הדפדפן (המשתמש ביטל, מפתח שכבר קיים, כתובת שלא מתאימה) */
function friendly(error, creating = false) {
  if (error?.name === 'AbortError') return null;
  if (error?.name === 'NotAllowedError') return creating ? 'הוספת המפתח בוטלה או שעבר הזמן. אפשר לנסות שוב.' : 'הכניסה בוטלה או שעבר הזמן. אפשר לנסות שוב, או להיכנס בקוד חד־פעמי.';
  if (error?.name === 'InvalidStateError') return 'במכשיר הזה כבר יש מפתח גישה לחשבון שלך.';
  if (error?.name === 'SecurityError') return 'מפתח גישה עובד רק בכתובת הקבועה של המערכת (rishum.school.example).';
  if (error?.name === 'NotSupportedError') return 'המכשיר או הדפדפן הזה לא תומכים במפתח גישה.';
  return error?.message || 'הפעולה לא הצליחה';
}

// ===== כניסה עם מפתח גישה =====
let conditional = null;          // בקשת המילוי האוטומטי הפתוחה (AbortController)
let conditionalTimer = null;

export function stopConditional() {
  clearTimeout(conditionalTimer); conditionalTimer = null;
  conditional?.abort(); conditional = null;
}

/** כניסה: בלחיצה (חלונית של המכשיר), או במילוי אוטומטי (conditional): המפתחות מופיעים ברשימה שנפתחת בשדה שם המשתמש */
export async function passkeySignIn({ deviceId, mode = 'button' } = {}) {
  stopConditional();
  const opts = await api('POST', '/api/passkeys/login/options', {});
  const ac = new AbortController();
  if (mode === 'conditional') conditional = ac;
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: requestOptions(opts.publicKey), signal: ac.signal, ...(mode === 'conditional' ? { mediation: 'conditional' } : {}) });
  } catch (error) {
    // במילוי האוטומטי המשתמש לא ביקש כלום: שגיאה של הדפדפן (אין מפתח, בוטל, לא נתמך) לא מוצגת
    if (mode === 'conditional') return null;
    const message = friendly(error);
    if (!message) return null;
    throw Object.assign(new Error(message), { name: error.name });
  } finally { if (conditional === ac) conditional = null; }
  if (!cred) return null;
  const r = await api('POST', '/api/passkeys/login/verify', { challengeId: opts.challengeId, credential: credentialJson(cred), deviceId });
  markPasskeyHere();
  return r;
}

/**
 * מילוי אוטומטי במסך הכניסה: מי שיש לו מפתח גישה במכשיר רואה אותו ברשימה של שדה שם המשתמש ונכנס בלחיצה אחת.
 * האתגר בשרת תקף 5 דקות, ולכן הבקשה מתחדשת לבד כל 4 דקות.
 */
// מילוי אוטומטי רק במכשיר שכבר הוסיפו בו או נכנסו בו עם מפתח גישה. בחלק מהדפדפנים (בעיקר ב־Windows) הבקשה פותחת מיד חלון של Windows
// ("בחר מפתח") במקום הצעה שקטה בשדה, וזה מבלבל את מי שבכלל לא משתמש במפתח. בכל מכשיר אחר יש את הכפתור "כניסה עם טביעת אצבע / מפתח גישה".
const HERE_KEY = 'rishum-passkey-here';
export function markPasskeyHere() { try { localStorage.setItem(HERE_KEY, '1'); } catch { /* אחסון חסום */ } }
const passkeyUsedHere = () => { try { return localStorage.getItem(HERE_KEY) === '1'; } catch { return false; } };
export async function startConditional({ deviceId, onSignedIn, onError }) {
  if (!passkeysSupported() || !passkeyUsedHere() || !(await PublicKeyCredential.isConditionalMediationAvailable?.().catch(() => false))) return false;
  const run = () => {
    clearTimeout(conditionalTimer);
    conditionalTimer = setTimeout(run, 4 * 60_000);
    passkeySignIn({ deviceId, mode: 'conditional' }).then(r => { if (r) { stopConditional(); onSignedIn(r); } }, error => { if (error.name !== 'AbortError') onError?.(error); });
  };
  run();
  return true;
}

// ===== Cloudflare Turnstile ("אני לא רובוט") =====
/** כל כישלון בטעינת בדיקת Cloudflare נרשם ברשימת התקלות בשרת (בלי פרטים אישיים), כדי שיהיה אפשר לראות אם ואיפה זה קורה */
function reportBotFault(reason, code = null) {
  try {
    const body = JSON.stringify({ reason, code: code == null ? null : String(code).slice(0, 24), path: location.pathname.slice(0, 60), online: navigator.onLine });
    if (!navigator.sendBeacon?.('/api/login/bot-fault', new Blob([body], { type: 'application/json' }))) {
      fetch('/api/login/bot-fault', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true, credentials: 'same-origin' }).catch(() => {});
    }
  } catch { /* הדיווח הוא תוספת */ }
}
let turnstileScript = null;
function loadTurnstile() {
  turnstileScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    const gone = why => { clearTimeout(t); s.remove(); turnstileScript = null;
      // בלי אינטרנט זו לא תקלה של הבדיקה: אומרים את זה בפשטות ולא מדווחים
      if (navigator.onLine === false) { reject(new Error('אין חיבור לאינטרנט. כניסה באתר אפשרית רק כשיש חיבור; בטאבלט של הישיבה נכנסים בקוד רושם גם בלי אינטרנט.')); return; }
      reportBotFault(why === 'timeout' ? 'script-timeout' : 'script-error'); reject(new Error('בדיקת האבטחה של Cloudflare לא נטענה. בדוק את החיבור לאינטרנט ונסה שוב.')); };
    const t = setTimeout(() => gone('timeout'), 10_000);
    s.onload = () => { clearTimeout(t); resolve(window.turnstile); };
    s.onerror = () => gone('error');
    document.head.append(s);
  });
  return turnstileScript;
}

/**
 * בדיקת בוט בתוך טופס. במצב המנוהל רוב האנשים לא רואים כלום: הבדיקה רצה ברקע, ורק כשיש חשד מופיעה תיבה ללחיצה.
 * token() מחזיר את האסימון (וממתין לו עד 15 שניות); אחרי כל שליחה reset(), כי אסימון משמש פעם אחת.
 */
export function botCheck(host, { siteKey, action }) {
  let widget = null, current = null;
  const waiters = [];
  const box = el('div', { class: 'bot-box bot-quiet' });
  const status = el('p', { class: 'bot-status', role: 'status' });
  host.replaceChildren(box, status);
  host.hidden = false;
  const settle = token => {
    current = token || null;
    if (current) { status.textContent = ''; for (const w of waiters.splice(0)) w.resolve(current); }
  };
  const fail = error => { status.textContent = error.message; for (const w of waiters.splice(0)) w.reject(error); };
  loadTurnstile().then(ts => {
    if (!box.isConnected) return;
    widget = ts.render(box, { sitekey: siteKey, action, appearance: 'interaction-only', theme: 'auto', size: (host.parentElement?.clientWidth ?? 0) < 300 ? 'compact' : 'flexible', 'refresh-expired': 'auto',
      callback: settle, 'expired-callback': () => settle(null), 'timeout-callback': () => { reportBotFault('challenge-timeout'); settle(null); },
      'error-callback': code => { reportBotFault('widget-error', code); settle(null); status.textContent = 'בדיקת האבטחה מתחדשת…'; },
      // Cloudflare מבקש לחיצה (חשד לבוט): התיבה נכנסת לטופס. אחרי הלחיצה היא יוצאת שוב.
      'before-interactive-callback': () => box.classList.remove('bot-quiet'), 'after-interactive-callback': () => box.classList.add('bot-quiet') });
  }, fail);
  return {
    token(ms = 15_000) {
      if (current) return Promise.resolve(current);
      if (!status.textContent) status.textContent = 'בודק שאתה לא רובוט…';
      return new Promise((resolve, reject) => {
        const w = { resolve, reject };
        waiters.push(w);
        setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reportBotFault('token-wait'); status.textContent = ''; reject(new Error('בדיקת האבטחה עוד לא הסתיימה. נסה שוב בעוד רגע.')); } }, ms);
      });
    },
    reset() { current = null; if (widget != null) try { window.turnstile?.reset(widget); } catch { /* הווידג'ט כבר הוסר */ } },
  };
}

// ===== תצוגה =====
const when = d => (d ? hebrewDateTime(d) : '—');
const sessionTitle = s => (s.tablet ? `${s.tablet} · ${s.browser}` : s.browser);
const sessionMeta = s => [s.methodLabel ? `נכנס עם ${s.methodLabel}${s.passkey ? ` (${s.passkey})` : ''}` : null, `נראה לאחרונה ${when(s.lastSeenAt)}`].filter(Boolean).join(' · ');

function sessionRow(s, { onEnd }) {
  return el('li', { class: 'sec-row' },
    el('span', { class: 'sec-ic', 'aria-hidden': 'true' }, icon(s.tablet ? 'tablet' : /טלפון|iPhone/.test(s.browser) ? 'smartphone' : 'monitor', { size: 18 })),
    el('div', { class: 'sec-main' },
      el('div', { class: 'sec-title' }, sessionTitle(s), s.current ? el('span', { class: 'tag tag-ok' }, 'המכשיר הזה') : null,
        s.pendingSignout ? el('span', { class: 'tag', title: 'המכשיר לא פנה לשרת מאז הניתוק. הוא יצא מהחשבון ברגע שיתחבר, והרישומים שעשה עד אז נשמרים.' }, 'יתנתק כשיתחבר') : null),
      el('div', { class: 'sec-meta' }, sessionMeta(s))),
    s.current || s.pendingSignout || !onEnd ? null : button('ניתוק', () => onEnd(s), { variant: 'quiet', size: 'sm', iconName: 'logout' }));
}

function passkeyRow(p, { onRename, onRemove }) {
  return el('li', { class: 'sec-row' },
    el('span', { class: 'sec-ic', 'aria-hidden': 'true' }, icon('fingerprint', { size: 18 })),
    el('div', { class: 'sec-main' },
      el('div', { class: 'sec-title' }, p.name, p.synced ? el('span', { class: 'tag', title: 'המפתח נשמר בחשבון Google / Apple / Microsoft ועובר לבד לשאר המכשירים שלך' }, 'מסונכרן') : null),
      el('div', { class: 'sec-meta' }, `נוסף ${when(p.createdAt)} · ${p.lastUsedAt ? `שימוש אחרון ${when(p.lastUsedAt)}` : 'עוד לא שימש לכניסה'}`)),
    el('div', { class: 'sec-actions' },
      onRename ? button('', () => onRename(p), { variant: 'quiet', size: 'sm', iconName: 'edit', ariaLabel: `שינוי השם של ${p.name}`, title: 'שינוי שם' }) : null,
      onRemove ? button('', () => onRemove(p), { variant: 'quiet', size: 'sm', iconName: 'trash', ariaLabel: `הסרת ${p.name}`, title: 'הסרה' }) : null));
}

/** שאלה קצרה עם שדה טקסט אחד, בתוך חלונית */
function askText({ title, label, value, confirmLabel = 'שמירה', maxlength = 60 }) {
  return new Promise(resolve => {
    const box = input({ value: value ?? '', maxlength, autocomplete: 'off' });
    let done = false;
    const save = () => { done = true; d.close(); resolve(box.value.trim()); };
    box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    const d = dialog({ title, size: 'sm', body: field(label, box), actions: [button(confirmLabel, save, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })],
      onClose: () => { if (!done) resolve(null); } });
    box.select();
  });
}

// ===== החשבון שלי: מפתחות גישה =====
export function passkeysSection() {
  const list = el('ul', { class: 'sec-list', 'aria-live': 'polite' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const addBtn = button('הוספת מפתח גישה במכשיר הזה', () => add(), { variant: 'primary', iconName: 'fingerprint' });
  const section = el('fieldset', { class: 'form-section sec-section' }, el('legend', {}, 'כניסה עם טביעת אצבע / מפתח גישה'),
    el('p', { class: 'field-hint sec-hint' }, 'כניסה מהירה: טביעת אצבע או זיהוי פנים בטלפון, Windows Hello או הקוד של המחשב. אפשר מפתח לכל מכשיר. הקוד החד־פעמי נשאר כגיבוי.'),
    list, error, el('div', { class: 'sec-foot' }, addBtn));
  async function load() {
    try {
      const r = await api('GET', '/api/passkeys');
      if (!r.enabled) { section.replaceChildren(el('legend', {}, 'כניסה עם טביעת אצבע / מפתח גישה'), el('p', { class: 'muted' }, 'הכניסה עם מפתח גישה כבויה כרגע במערכת.')); return; }
      list.replaceChildren(...(r.passkeys.length ? r.passkeys.map(p => passkeyRow(p, { onRename: rename, onRemove: remove }))
        : [el('li', { class: 'sec-empty muted' }, 'עדיין אין מפתחות גישה לחשבון.')]));
    } catch (err) { error.textContent = err.message; }
  }
  async function add() {
    error.textContent = '';
    if (!passkeysSupported()) { error.textContent = 'הדפדפן הזה לא תומך במפתח גישה. אפשר לנסות ב־Chrome, Safari או Edge מעודכנים.'; return; }
    try {
      const opts = await api('POST', '/api/passkeys/register/options', {});
      let cred;
      try { cred = await navigator.credentials.create({ publicKey: creationOptions(opts.publicKey) }); }
      catch (err) { const m = friendly(err, true); if (m) error.textContent = m; return; }
      const r = await api('POST', '/api/passkeys/register/verify', { challengeId: opts.challengeId, credential: credentialJson(cred), name: opts.suggestedName });
      markPasskeyHere();
      toast(`נוסף מפתח גישה: ${r.name}. מעכשיו אפשר להיכנס במכשיר הזה בלחיצה אחת.`);
      await load();
    } catch (err) { error.textContent = err.message; }
  }
  async function rename(p) {
    const name = await askText({ title: 'שם למפתח הגישה', label: 'השם (למשל "הטלפון שלי")', value: p.name });
    if (!name || name === p.name) return;
    try { await api('POST', '/api/passkeys/rename', { id: p.id, name }); await load(); } catch (err) { error.textContent = err.message; }
  }
  async function remove(p) {
    if (!(await confirmDialog({ title: 'הסרת מפתח גישה', message: `"${p.name}" יוסר, ואי אפשר יהיה להיכנס איתו יותר. הכניסה בקוד חד־פעמי ממשיכה לעבוד. כדאי גם למחוק אותו מהגדרות המכשיר (מנהל הסיסמאות).`, confirmLabel: 'הסרה', danger: true }))) return;
    try { await api('POST', '/api/passkeys/remove', { id: p.id }); toast('המפתח הוסר'); await load(); } catch (err) { error.textContent = err.message; }
  }
  if (!passkeysSupported()) addBtn.hidden = true;
  load();
  return section;
}

// ===== החשבון שלי: מכשירים מחוברים =====
export function sessionsSection() {
  const list = el('ul', { class: 'sec-list', 'aria-live': 'polite' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const othersBtn = button('יציאה מכל המכשירים האחרים', () => endOthers(), { variant: 'secondary', iconName: 'logout' });
  const section = el('fieldset', { class: 'form-section sec-section' }, el('legend', {}, 'מכשירים מחוברים'),
    list, error, el('div', { class: 'sec-foot' }, othersBtn),
    el('p', { class: 'field-hint sec-hint' }, 'מכשיר בלי אינטרנט יתנתק ברגע שיתחבר. רישומי נוכחות שנעשו בו עד אז נשמרים.'));
  async function load() {
    try {
      const { sessions } = await api('GET', '/api/sessions');
      list.replaceChildren(...sessions.map(s => sessionRow(s, { onEnd: end })));
      othersBtn.hidden = !sessions.some(s => !s.current && !s.pendingSignout);
    } catch (err) { error.textContent = err.message; }
  }
  async function end(s) {
    try { await api('POST', '/api/sessions/end', { id: s.id }); toast(s.tablet ? 'החיבור נותק. אם הטאבלט בלי אינטרנט, הוא יתנתק כשיתחבר.' : 'החיבור נותק'); await load(); } catch (err) { error.textContent = err.message; }
  }
  async function endOthers() {
    if (!(await confirmDialog({ title: 'יציאה מכל המכשירים האחרים', message: 'כל המכשירים והדפדפנים האחרים שמחוברים לחשבון שלך ייצאו ממנו (המכשיר הזה נשאר מחובר). טאבלט בלי אינטרנט ייצא כשיתחבר, והרישומים שעשה עד אז נשמרים.', confirmLabel: 'ניתוק כולם', danger: true }))) return;
    try { const r = await api('POST', '/api/sessions/end-others', {}); toast(r.ended ? `נותקו ${r.ended} חיבורים` : 'אין חיבורים אחרים'); await load(); } catch (err) { error.textContent = err.message; }
  }
  load();
  return section;
}

// ===== המנהל: חיבורים, מפתחות ושם של משתמש =====
/** APK 1.6.2: the tablets "also revoke the tablets" revokes (his sessions not signed out yet, src/account-security.mjs), each once */
export const revokedTablets = r => [...new Map((r?.sessions ?? []).filter(s => s.tablet && !s.tabletRevoked && !s.pendingSignout)
  .map(s => [s.tabletId ?? s.tablet, { label: s.tablet, info: s.tabletApp }])).values()];

export async function openUserSecurity(user, { onChanged } = {}) {
  const body = el('div', { class: 'sec-dialog' }, el('p', { class: 'muted' }, 'טוען…'));
  const error = el('p', { class: 'notice notice-error dialog-error', role: 'alert', hidden: true });
  const show = message => { error.replaceChildren(icon('alert'), message); error.hidden = false; };
  // the personal code for the tablets (public/tablet-code.mjs), for every user: the section itself says when he may not have one
  const codeHost = el('div');
  import('./tablet-code.mjs').then(m => codeHost.replaceChildren(m.tabletCodeSection({ user: { id: user.id, name: user.display_name } }))).catch(() => codeHost.remove());
  const d = dialog({ title: `חיבורים ואבטחה: ${user.display_name}`, size: 'md', body: el('div', {}, body, codeHost, error), actions: [button('סגירה', () => d.close(), { variant: 'quiet' })], onClose: () => onChanged?.() });
  async function load() {
    let r;
    try { r = await api('GET', `/api/users/security?id=${encodeURIComponent(user.id)}`); } catch (err) { body.replaceChildren(); show(err.message); return; }
    error.hidden = true;
    const tablets = r.sessions.some(s => s.tablet);
    const revokeBox = el('input', { type: 'checkbox' });
    const connBox = el('input', { type: 'checkbox' });
    const active = r.sessions.filter(s => !s.pendingSignout);
    body.replaceChildren(
      el('section', { class: 'sec-block' }, el('h3', {}, `מחובר עכשיו (${active.length})`),
        r.sessions.length ? el('ul', { class: 'sec-list' }, r.sessions.map(s => sessionRow(s, { onEnd: endOne }))) : el('p', { class: 'muted' }, 'אין חיבורים פעילים.'),
        active.length || r.connectors.length ? el('div', { class: 'sec-signout' },
          tablets && r.canRevokeDevices ? el('label', { class: 'check' }, revokeBox, 'גם ביטול הטאבלטים שהוא מחובר בהם (רק אם מכשיר אבד או נגנב: כל רישום שייחתם בהם מעכשיו יידחה, גם של רושמים אחרים. האפליקציה בהם, מגרסה 1.6.2, תנסה קודם לשלוח את מה שממתין, ואחר כך תמחק את הנתונים שנשמרו בהם)') : null,
          // APK 1.6.2 review: a manager without devices.manage is not offered the tablets (the AI card says the same)
          tablets && !r.canRevokeDevices ? el('p', { class: 'field-hint' }, 'הניתוק לא מבטל את הטאבלטים שהוא מחובר בהם: ביטול טאבלטים דורש הרשאת ניהול טאבלטים.') : null,
          r.connectors.length ? el('label', { class: 'check' }, connBox, `גם חיבורי Claude / ChatGPT (${r.connectors.map(c => c.client).join(', ')})`) : null,
          el('div', {}, button('ניתוק מכל המכשירים', () => endAll(revokeBox.checked, connBox.checked, revokedTablets(r)), { variant: 'danger', iconName: 'logout' })),
          el('p', { class: 'field-hint' }, 'מכשיר בלי אינטרנט יתנתק ברגע שיתחבר. הרישומים שנעשו עד הניתוק נשארים תקפים, אלא אם בוטל גם הטאבלט.')) : null),
      el('section', { class: 'sec-block' }, el('h3', {}, `מפתחות גישה (${r.passkeys.length})`),
        r.passkeys.length ? el('ul', { class: 'sec-list' }, r.passkeys.map(p => passkeyRow(p, { onRemove: removeKey }))) : el('p', { class: 'muted' }, 'למשתמש אין מפתחות גישה. הוא יכול להוסיף ב"החשבון שלי".')));
  }
  async function endOne(s) {
    try { await api('POST', '/api/users/signout', { id: user.id, sessionId: s.id }); toast('החיבור נותק'); await load(); } catch (err) { show(err.message); }
  }
  async function endAll(revokeDevices, includeConnectors, devices = []) {
    // APK 1.6.2: a revoked tablet's app from 1.6.2 sends what waits first (up to a minute), then deletes what it keeps, everybody's
    // on it; an older app keeps everything. Each kind named when they differ (public/revoke-text.mjs, as the AI card says it)
    const revokeText = revokeDevices ? ` הטאבלטים שהוא מחובר בהם יבוטלו, וצריך יהיה לרשום אותם מחדש. ${(await import('./revoke-text.mjs')).revokeManyText(devices)}` : '';
    if (!(await confirmDialog({ title: 'ניתוק מכל המכשירים', message: `${user.display_name} ייצא מהחשבון בכל המכשירים${includeConnectors ? ', כולל Claude / ChatGPT' : ''}.${revokeDevices ? revokeText : ''} אפשר להיכנס שוב רגיל.`, confirmLabel: 'ניתוק', danger: true }))) return;
    try {
      const r = await api('POST', '/api/users/signout', { id: user.id, revokeDevices, includeConnectors });
      toast(`נותקו ${r.ended} חיבורים${r.devicesRevoked ? ` · בוטלו ${r.devicesRevoked} טאבלטים` : ''}${r.connectors ? ` · ${r.connectors} חיבורי AI` : ''}`);
      await load();
    } catch (err) { show(err.message); }
  }
  async function removeKey(p) {
    if (!(await confirmDialog({ title: 'הסרת מפתח גישה', message: `המפתח "${p.name}" של ${user.display_name} יוסר. אי אפשר יהיה להיכנס איתו; הכניסה בקוד חד־פעמי ממשיכה לעבוד.`, confirmLabel: 'הסרה', danger: true }))) return;
    try { await api('POST', '/api/passkeys/remove', { id: p.id }); toast('המפתח הוסר'); await load(); } catch (err) { show(err.message); }
  }
  load();
}

/** שינוי שם של משתמש (שם לתצוגה ושם משתמש לכניסה), בחלונית קטנה מתוך רשימת המשתמשים */
export function openRename(user, { onSaved } = {}) {
  const name = input({ value: user.display_name, maxlength: 80, autocomplete: 'off' });
  const username = input({ value: user.username ?? '', maxlength: 40, autocomplete: 'off', placeholder: 'למשל moshe או משה כהן' });
  const error = el('p', { class: 'notice notice-error dialog-error', role: 'alert', hidden: true });
  const d = dialog({ title: `שינוי שם: ${user.display_name}`, size: 'sm', body: el('div', { class: 'form-stack' },
    field('שם לתצוגה', name, { required: true, hint: 'כך הוא יופיע בכל המערכת: ביומנים, במשימות, בהודעות.' }),
    field('שם משתמש לכניסה', username, { hint: 'לא חובה. ריק = כניסה רק במייל, בטלפון או במפתח גישה.' }), error),
  actions: [button('שמירה', async () => {
    error.hidden = true;
    if (!name.value.trim()) { error.replaceChildren(icon('alert'), 'צריך למלא שם.'); error.hidden = false; name.focus(); return; }
    try {
      const r = await api('POST', '/api/users/rename', { id: user.id, displayName: name.value, username: username.value.trim() });
      d.close(); toast(r.unchanged ? 'לא היה שינוי' : 'השם עודכן'); onSaved?.();
    } catch (err) { error.replaceChildren(icon('alert'), err.message); error.hidden = false; }
  }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  name.select();
}
