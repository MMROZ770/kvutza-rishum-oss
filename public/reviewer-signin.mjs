// Round 22: "Reviewer sign-in" on the sign-in page, for Google Play's reviewers (src/play-reviewer.mjs). Shown only while the admin
// keeps the reviewer account on (GET /api/login/options: reviewer). A small link opens a username and a password; Google's reviewers
// do not read Hebrew, so everything here is in English and in Hebrew. In production the password is this account's only: anyone
// else gets the usual message. The same invisible check as the one-time code (ALTCHA, our own server) runs before the request.
import { el, api, button, field, input } from './ui.mjs';

const MIN_FORM_MS = 2300;            // the server refuses a form sent faster than a person (2 seconds after the check started)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** English first (Google's reviewers), then the server's own words (Hebrew, or already in both languages) */
function explain(err) {
  const said = String(err?.message ?? '').trim();
  if (said.includes(' · ')) return [said.split(' · ')[0], said.split(' · ').slice(1).join(' · ')];
  if (err?.offline || err?.status === 0) return ['No connection. Check the network and try again.', said];
  if (err?.status === 401) return ['Incorrect username or password.', said];
  if (err?.status === 429) return ['Too many attempts. Please wait a few minutes and try again.', said];
  if (/רק רגע/.test(said)) return ['One moment, please. Try again in a few seconds.', said];
  if (/לאמת את הדפדפן/.test(said)) return ['The browser could not be verified. Reload the page and try again.', said];
  if (err?.status === 403) return ['This sign-in is only for the Google Play review account.', said];
  return ['Sign-in failed. Please try again.', said];
}

/**
 * Mounts the link and its form in host (an empty element on the sign-in page).
 * @param {HTMLElement} host
 * @param {{ deviceId?: string, altcha?: boolean }} opts
 */
export function mountReviewerSignin(host, { deviceId, altcha = false } = {}) {
  const username = input({ type: 'text', autocomplete: 'username', dir: 'ltr', autocapitalize: 'none', spellcheck: 'false', name: 'reviewer-username' });
  const password = input({ type: 'password', autocomplete: 'current-password', dir: 'ltr', name: 'reviewer-password' });
  const error = el('p', { class: 'field-error reviewer-error', role: 'alert' });
  let check = null, startedAt = 0;
  const startCheck = async () => {
    if (!altcha || check) return;
    startedAt = Date.now();
    check = (await import('./altcha-client.mjs')).altchaCheck();
  };
  const show = err => {
    const [en, he] = explain(err);
    error.replaceChildren(...[el('span', { dir: 'ltr', lang: 'en', class: 'reviewer-error-en' }, en), he ? el('span', { dir: 'rtl', lang: 'he' }, he) : null].filter(Boolean));
  };
  const form = el('form', { class: 'reviewer-form', novalidate: true, hidden: true, lang: 'en' },
    el('p', { class: 'muted reviewer-note', dir: 'ltr' }, 'For the Google Play review team. Read-only test data.'),
    field('Username · שם משתמש', username), field('Password · סיסמה', password),
    button('Sign in · כניסה', null, { variant: 'primary', type: 'submit' }), error);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    error.replaceChildren();
    if (!username.value.trim() || !password.value) { show({ status: 400, message: 'Enter the username and the password. · צריך להקליד שם משתמש וסיסמה.' }); return; }
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      let botToken;
      if (altcha) {
        await startCheck();
        await wait(Math.max(0, MIN_FORM_MS - (Date.now() - startedAt)));
        botToken = await check.token();
      }
      await api('POST', '/api/login/password', { username: username.value.trim(), password: password.value, deviceId, botToken });
      location.reload();
    } catch (err) {
      show(err);
      if (check) { check.reset(); startedAt = Date.now(); }
    } finally { submit.disabled = false; }
  });
  const link = el('button', { type: 'button', class: 'reviewer-link', dir: 'ltr', 'aria-expanded': 'false' }, 'כניסת בודקים · Reviewer sign-in');
  link.addEventListener('click', () => {
    form.hidden = !form.hidden;
    link.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) { startCheck(); username.focus(); }
  });
  host.replaceChildren(link, form);
  host.hidden = false;
}
