// אימות של טלפון או מייל בקוד בן 6 ספרות: בחירת פרט הקשר, שליחת הקוד, והקלדתו (עם הדבקה ומעבר אוטומטי בין הספרות).
// משמש בכניסה (code/verify: נפתח חיבור), ובאימות של פרט קשר נוסף שנכתב בטופס (verify-contact).
// Round 22: no choice of channel. With "קודי אימות גם בוואטסאפ" on (site.channels.whatsapp) a phone gets the code by SMS and by
// WhatsApp together (a number SMS does not reach: WhatsApp only); off, by SMS only, and WhatsApp is not mentioned at all.
import { T } from './strings.mjs';
import { el, clear, button, linkButton, notice, uid, announce } from './dom.mjs';
import { api, botCheck } from './api.mjs';
import { stripInvisible, validEmail, phoneAllowed } from '/adm-form-core.mjs';
import { intlPhone, formatPhone } from '/phones.mjs';

const RESEND_SECONDS = 45;

/** שש תיבות לספרות הקוד. onFull(code) נקרא כשכולן מלאות. */
export function codeBoxes(onFull) {
  const inputs = [];
  const read = () => inputs.map(i => i.value).join('');
  const spread = (from, digits) => {
    for (let i = 0; i < digits.length && from + i < 6; i++) inputs[from + i].value = digits[i];
    const next = Math.min(5, from + digits.length);
    inputs[next].focus();
    if (read().length === 6) onFull(read());
  };
  for (let n = 0; n < 6; n++) {
    const input = el('input', { class: 'code-box', type: 'text', inputmode: 'numeric', autocomplete: n === 0 ? 'one-time-code' : 'off', maxlength: n === 0 ? 6 : 1, dir: 'ltr', 'aria-label': T.verify.codeDigit(n + 1) });
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '');
      input.value = '';
      if (digits) spread(n, digits);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Backspace' && !input.value && n > 0) { inputs[n - 1].value = ''; inputs[n - 1].focus(); event.preventDefault(); }
      if (event.key === 'ArrowLeft' && n > 0) inputs[n - 1].focus();
      if (event.key === 'ArrowRight' && n < 5) inputs[n + 1].focus();
    });
    input.addEventListener('paste', event => {
      const digits = (event.clipboardData?.getData('text') ?? '').replace(/\D/g, '').slice(0, 6);
      if (!digits) return;
      event.preventDefault();
      for (const i of inputs) i.value = '';
      spread(0, digits);
    });
    input.addEventListener('focus', () => input.select());
    inputs.push(input);
  }
  return { node: el('div', { class: 'code-row', dir: 'ltr', role: 'group', 'aria-label': T.verify.codeLabel }, inputs), read,
    clear() { for (const i of inputs) i.value = ''; inputs[0].focus(); }, fill(code) { spread(0, String(code)); }, focus: () => inputs[0].focus() };
}

/**
 * לוח האימות.
 * site: תשובת ‎/api/apply/site‎ · channels: הערוצים שהטופס מתיר · fixed: { kind, value } כשמאמתים פרט שכבר נכתב בטופס
 * submissionId: כשנתון, האימות נרשם על הטופס הזה (verify-contact) ולא פותח חיבור חדש · onDone(result): אחרי אימות מוצלח
 */
export function verifyPanel({ site, channels = ['sms', 'whatsapp', 'email'], fixed = null, submissionId = null, onDone, lead = true }) {
  const waOn = !!site?.channels?.whatsapp;
  // round 22: the form allows a phone when its settings have sms or whatsapp (a form saved before the one box for the phone)
  const allow = { phone: phoneAllowed(channels), email: channels.includes('email') };
  const state = { kind: fixed?.kind ?? (allow.phone ? 'phone' : 'email'), value: fixed?.value ?? '', timer: null };
  const host = el('div', { class: 'verify' });
  const botHost = el('div', { class: 'bot-host', hidden: true });
  const bot = botCheck(botHost, site?.bot?.altcha);
  const error = el('p', { class: 'form-error', role: 'alert' });
  const fail = e => { error.textContent = e?.message ?? T.errors.generic; };

  /** האם אפשר לשלוח קוד למספר הזה: כשהוואטסאפ דלוק תמיד; אחרת ב־SMS בלבד (מספר ישראלי: רק אם הוגדר SMS ישראלי) */
  const phoneOk = phone => waOn || !phone?.startsWith('+972') || !!site?.channels?.smsIsrael;
  const shown = () => (state.kind === 'phone' ? formatPhone(state.value) : state.value);

  async function sendCode() {
    error.textContent = '';
    const botToken = await bot.token();
    try {
      return await api('POST', 'code/request', { kind: state.kind, value: state.value, channel: state.kind === 'email' ? 'email' : waOn ? 'auto' : 'sms', botToken });
    } finally { bot.reset(); }
  }

  function askStep() {
    clearInterval(state.timer);
    const id = uid('v');
    const input = el('input', { class: 'input ltr', id, dir: 'ltr', autocomplete: state.kind === 'phone' ? 'tel' : 'email', type: state.kind === 'phone' ? 'tel' : 'email', inputmode: state.kind === 'phone' ? 'tel' : 'email',
      'aria-describedby': `${id}-h`, value: state.kind === 'phone' && state.value ? formatPhone(state.value) : state.value, enterkeyhint: 'send' });
    const channelHost = el('div', { class: 'verify-channels' });
    const hint = el('p', { class: 'q-help', id: `${id}-h` }, state.kind === 'phone' ? T.verify.phoneHint : T.verify.spam);
    const normalized = () => (state.kind === 'phone' ? intlPhone(stripInvisible(input.value)) : (validEmail(stripInvisible(input.value).replace(/\s+/g, '').toLowerCase()) ? stripInvisible(input.value).replace(/\s+/g, '').toLowerCase() : null));
    // a number no code can go to now (an Israeli number while there is no Israeli SMS and WhatsApp is off): say so, and offer e-mail
    const drawChannels = () => {
      clear(channelHost);
      if (state.kind !== 'phone') return;
      const phone = fixed ? state.value : intlPhone(stripInvisible(input.value));
      if (phone && !phoneOk(phone)) channelHost.append(notice('info', T.verify.noChannel));
    };
    input.addEventListener('input', drawChannels);
    const submit = async () => {
      error.textContent = '';
      const value = fixed ? state.value : normalized();
      if (!value) { fail({ message: state.kind === 'phone' ? T.verify.badPhone : T.verify.badEmail }); input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      state.value = value;
      drawChannels();
      if (state.kind === 'phone' && !phoneOk(value)) return;
      try { codeStep(await sendCode()); } catch (e) { fail(e); }
    };
    const kinds = !fixed && allow.phone && allow.email ? el('div', { class: 'seg seg-wide', role: 'group', 'aria-label': T.verify.title }, ['phone', 'email'].map(k =>
      el('button', { type: 'button', class: `seg-btn${state.kind === k ? ' is-on' : ''}`, 'aria-pressed': String(state.kind === k), onclick: () => { if (state.kind !== k) { state.kind = k; state.value = ''; error.textContent = ''; askStep(); } } }, T.verify[k]))) : null;
    const sendBtn = button(T.verify.send, submit, { variant: 'primary', busyLabel: T.verify.sending });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendBtn.click(); } });
    const form = el('form', { class: 'verify-form', novalidate: true, onsubmit: e => { e.preventDefault(); } },
      kinds,
      fixed ? el('p', { class: 'verify-target' }, T.contact.verifyText(shown())) : el('div', { class: 'q' }, el('label', { class: 'q-label', for: id }, state.kind === 'phone' ? T.verify.phoneLabel : T.verify.emailLabel), input, hint),
      channelHost, botHost, error,
      el('div', { class: 'actions' }, sendBtn));
    // append של הדפדפן כותב null כטקסט "null": נכנסים רק צמתים אמיתיים
    clear(host).append(...[lead && !fixed ? el('div', { class: 'verify-lead' }, el('p', {}, T.verify.why), el('p', { class: 'strong' }, T.verify.whose)) : null, form].filter(Boolean));
    drawChannels();
    if (!fixed && host.isConnected && host.dataset.started) input.focus();
    host.dataset.started = '1';
  }

  function codeStep(sent) {
    clearInterval(state.timer);
    error.textContent = '';
    const status = el('p', { class: 'q-help', role: 'status' });
    // where the code went: the server says how (via): SMS and WhatsApp, WhatsApp only, or as before (SMS, e-mail)
    // the number or address isolated left to right (U+2066…U+2069), so "+1-929-555-0101" is not turned around inside the Hebrew line
    const iso = () => `⁦${shown()}⁩`;
    const sentLine = r => (state.kind === 'phone' && r?.via?.includes('whatsapp') ? (r.via.includes('sms') ? T.verify.sentToBoth(iso()) : T.verify.sentToWhatsApp(iso())) : T.verify.sentTo(iso()));
    const sentText = el('span', {}, sentLine(sent));
    let busy = false;
    const check = async code => {
      if (busy) return;
      busy = true;
      error.textContent = '';
      status.textContent = T.verify.checking;
      try {
        const body = { kind: state.kind, value: state.value, code };
        const result = submissionId ? await api('POST', 'verify-contact', { id: submissionId, ...body }) : await api('POST', 'code/verify', body);
        clearInterval(state.timer);
        announce(T.verify.done);
        onDone?.(result, { kind: state.kind, value: state.value });
      } catch (e) { status.textContent = ''; fail(e); boxes.clear(); } finally { busy = false; }
    };
    const boxes = codeBoxes(check);
    let left = RESEND_SECONDS;
    const again = linkButton(T.verify.resend, async () => {
      try { const r = await sendCode(); sentText.textContent = sentLine(r); status.textContent = T.verify.resent; showDemo(r); boxes.clear(); left = RESEND_SECONDS; tick(); state.timer = setInterval(tick, 1000); } catch (e) { fail(e); }
    });
    const wait = el('span', { class: 'muted' });
    const tick = () => { left -= 1; const ready = left <= 0; again.hidden = !ready; wait.hidden = ready; wait.textContent = ready ? '' : T.verify.resendIn(left); if (ready) clearInterval(state.timer); };
    const demoHost = el('div', {});
    const showDemo = r => { clear(demoHost); if (r?.demoCode) demoHost.append(notice('demo', el('span', { class: 'demo-tag' }, T.common.demo), ' ', linkButton(T.verify.demoCode(r.demoCode), () => boxes.fill(r.demoCode)))); };
    clear(host).append(...[
      el('p', { class: 'verify-target' }, sentText, ' ', fixed ? null : linkButton(T.verify.change, () => askStep())),
      state.kind === 'email' ? el('p', { class: 'q-help' }, T.verify.spam) : null,
      el('div', { class: 'q' }, el('div', { class: 'q-label' }, T.verify.codeLabel), boxes.node), status, error, demoHost,
      el('p', { class: 'verify-again' }, again, wait), botHost].filter(Boolean));
    showDemo(sent);
    tick();
    state.timer = setInterval(tick, 1000);
    boxes.focus();
  }

  askStep();
  return host;
}
