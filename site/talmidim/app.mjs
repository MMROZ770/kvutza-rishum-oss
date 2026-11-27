// נקודת הכניסה של האתר הציבורי (talmidim.school.example). טוען את ‎/api/apply/site‎, מנווט לפי הכתובת, ומחבר את כל המסכים:
// דף הבית (שתי דלתות), אימות טלפון או מייל, מילוי הטופס עמוד-עמוד עם שמירה אוטומטית, סיכום ושליחה, האזור האישי,
// פתיחת קישור אישי להמשך, והזמנת ממליץ. שום HTML לא נבנה ממחרוזות: הכל דרך el() (dom.mjs), ועיצוב דרך CSSOM — בלי style בתוך HTML (CSP).
import { T } from './strings.mjs';
import { el, clear, button, linkButton, notice, icon, announce, dialog, lines, hebDay, clockTime, uid } from './dom.mjs';
import { api, ApiError, botCheck } from './api.mjs';
import { verifyPanel } from './verify.mjs';
import { renderPage, reviewList, createField, itemError } from './form-render.mjs';
import { pagesOf, inputItems, isVisible } from '/adm-form-core.mjs';
import { hebrewDate } from '/hebrew.mjs';

let site = null;

// ===== עזרי תצוגה וניווט =====
const mainEl = () => document.getElementById('main');
const accountEl = () => document.getElementById('account');
const footEl = () => document.getElementById('foot');

function show(...nodes) {
  const main = clear(mainEl());
  main.append(...nodes.flat(Infinity).filter(n => n != null && n !== false && n !== ''));
  main.focus?.();
  window.scrollTo(0, 0);
  return main;
}
const showLoading = () => show(el('p', { class: 'loading' }, T.common.loading));
const backHome = () => el('p', { class: 'actions' }, el('a', { class: 'btn btn-primary', href: '/' }, T.common.home));

function showError(e) {
  show(el('h1', { class: 'title' }, T.errors.generic),
    e?.message && e.message !== T.errors.generic ? el('p', { class: 'lead' }, e.message) : null, backHome());
}

function go(path, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', path);
  else history.pushState({}, '', path);
  route();
}
window.addEventListener('popstate', () => route());

// ניווט פנימי: כל קישור לכתובת של האתר נפתח בלי טעינה מחדש
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const a = event.target.closest?.('a[href^="/"]');
  if (!a || a.target === '_blank' || a.hasAttribute('data-full')) return;
  const url = new URL(a.href, location.origin);
  if (url.origin !== location.origin) return;
  event.preventDefault();
  go(url.pathname + url.search);
});

// ===== מסגרת הדף (כותרת עליונה, כותרת תחתונה) =====
function renderAccount() {
  const host = accountEl();
  if (!host) return;
  clear(host);
  const s = site?.session;
  if (s) {
    host.append(el('span', { class: 'who-chip' }, icon(s.kind === 'invite' ? 'user' : s.kind === 'email' ? 'mail' : 'phone', { size: 16 }), el('span', { class: 'who-name' }, s.masked)),
      linkButton(T.common.logout, logout));
  } else {
    host.append(el('a', { class: 'account-link', href: '/sheli' }, icon('user', { size: 16 }), T.common.myArea));
  }
}
function renderFoot() {
  const host = footEl();
  if (host) clear(host).append(T.common.foot);
}
async function logout() {
  try { await api('POST', 'logout'); } catch { /* נמשיך בכל מקרה */ }
  try { site = await api('GET', 'site'); } catch { /* נשתמש במה שיש */ }
  renderAccount();
  go('/');
}

// ===== ניתוב =====
async function route() {
  renderAccount();
  const url = new URL(location.href);
  const { pathname, searchParams } = url;
  try {
    if (pathname === '/c') return await openLink(searchParams.get('t'));
    if (pathname === '/sheli') return await myArea();
    if (pathname === '/') {
      if (site?.session?.kind === 'invite') return await inviteHome();
      if (searchParams.get('preview')) return await startForm(null, { preview: searchParams.get('preview') });
      return home();
    }
    const slug = pathname.slice(1);
    if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) return await startForm(slug, { preview: searchParams.get('preview') });
    return notFound();
  } catch (e) { showError(e); }
}

// ===== דף הבית =====
function home() {
  const h = T.home;
  const applicant = site?.forms?.find(f => f.kind === 'applicant');
  const rec = site?.forms?.find(f => f.kind === 'recommendation');
  const closed = applicant && !applicant.open;
  const doors = el('div', { class: 'doors' },
    el('a', { class: `door door-primary${closed ? ' is-off' : ''}`, href: applicant && !closed ? `/${applicant.slug}` : '/sheli' },
      el('span', { class: 'door-icon' }, icon('pen', { size: 30 })),
      el('span', { class: 'door-main' }, el('span', { class: 'door-title' }, h.start), el('span', { class: 'door-sub' }, h.startText))),
    el('a', { class: 'door', href: '/sheli' },
      el('span', { class: 'door-icon' }, icon('user', { size: 30 })),
      el('span', { class: 'door-main' }, el('span', { class: 'door-title' }, h.resume), el('span', { class: 'door-sub' }, h.resumeText))));
  show(
    el('h1', { class: 'title' }, h.title),
    el('p', { class: 'lead' }, h.lead),
    // round 15: while the site is for staff only, say so on top (codes go only to staff)
    site?.staffOnly ? notice('info', 'האתר עוד לא נפתח להרשמה. בינתיים הוא פתוח רק לצוות הישיבה, לבדיקות.') : null,
    // round 16: closed to all, or open to invited people only
    site?.maintenance ? notice('info', site.maintenanceText || 'האתר סגור כרגע. נעדכן כשייפתח.') : null,
    site?.pilotOnly ? notice('info', 'האתר פתוח כרגע רק למוזמנים. מי שקיבל הזמנה נכנס מהקישור שבהזמנה.') : null,
    closed ? notice('info', applicant.closedText || h.closed) : null,
    !applicant ? notice('info', el('div', {}, el('p', { class: 'strong' }, h.notYet), el('p', {}, h.notYetText))) : null,
    doors,
    rec ? el('p', { class: 'rec-link' }, el('a', { class: 'link-quiet', href: `/${rec.slug}` }, h.recommender)) : null,
    el('section', { class: 'steps' },
      el('h2', { class: 'steps-title' }, h.steps),
      el('ol', { class: 'steps-list' }, [h.step1, h.step2, h.step3, h.step4].map(s => el('li', {}, s))),
      el('p', { class: 'q-help' }, h.stepsNote)));
}

function notFound() {
  show(el('h1', { class: 'title' }, T.errors.notFoundTitle), el('p', { class: 'lead' }, T.errors.notFoundText), backHome());
}
function formClosed(title, text) {
  show(el('h1', { class: 'title' }, title), text ? el('p', { class: 'lead' }, text) : null, backHome());
}

// ===== פתיחת טופס: הבאת ההגדרה, שער אימות (אם צריך), ואז טיוטה =====
async function startForm(slug, { preview = null, forApplicant = null } = {}) {
  showLoading();
  let form;
  try {
    form = await api('GET', preview ? `form?preview=${encodeURIComponent(preview)}` : `form?slug=${encodeURIComponent(slug)}`);
  } catch (e) {
    if (e.status === 404 && e.data?.notPublished) return formClosed(T.form.notPublished, '');
    if (e.status === 404) return notFound();
    return showError(e);
  }
  if (form.preview) return runForm({ form, def: form.definition, preview: true });
  if (!form.open) return formClosed(T.form.closedTitle, form.closedText || T.form.closedText);
  if (form.settings.verify !== 'none' && !site.session) return verifyGate(form, forApplicant);
  return openDraft(form, { forApplicant });
}

function verifyGate(form, forApplicant) {
  const panel = verifyPanel({ site, channels: form.settings.channels, onDone: async () => {
    try { site = await api('GET', 'site'); } catch { /* נמשיך */ }
    renderAccount();
    await openDraft(form, { forApplicant });
  } });
  show(el('h1', { class: 'title' }, form.title), panel, el('p', { class: 'actions' }, linkButton(T.common.home, () => go('/'))));
}

async function openDraft(form, { forApplicant = null } = {}) {
  showLoading();
  let res;
  try {
    res = await api('POST', 'draft', forApplicant ? { slug: form.slug, forApplicant } : { slug: form.slug });
  } catch (e) {
    if (e.status === 409 && e.data?.closed) return formClosed(T.form.closedTitle, e.data.error || T.form.closedText);
    if (e.status === 401) return verifyGate(form, forApplicant);
    return showError(e);
  }
  if (res.already) return alreadySent(form, res.already);
  let full;
  try { full = await api('GET', `submission?id=${res.id}`); } catch (e) { return showError(e); }
  runForm({ form, def: full.definition, submission: full, resumed: res.resumed });
}

function alreadySent(form, already) {
  show(
    el('h1', { class: 'title' }, T.form.already),
    el('p', { class: 'lead' }, T.form.alreadyName(already.name, hebDay(already.submittedAt))),
    el('p', {}, T.form.alreadyText),
    el('div', { class: 'actions' },
      el('a', { class: 'btn btn-primary', href: '/sheli' }, T.form.alreadyView),
      el('a', { class: 'btn btn-quiet', href: '/' }, T.common.home)));
}

// ===== מילוי הטופס עמוד-עמוד =====
function runForm({ form, def, submission = null, preview = false, resumed = false }) {
  const id = submission?.id ?? null;
  const draftMode = !!id && !preview;
  const settings = submission?.settings ?? form.settings;
  const answers = { ...(submission?.answers ?? {}) };
  const verified = (submission?.contacts ?? []).slice();
  const fileMeta = new Map((submission?.files ?? []).map(f => [f.id, { filename: f.filename, mime: f.mime, size: f.size }]));
  const localKey = `talmidim:draft:${id || form.slug}`;
  const loadLocal = () => { try { return JSON.parse(sessionStorage.getItem(localKey) || 'null'); } catch { return null; } };
  const saveLocal = () => { try { sessionStorage.setItem(localKey, JSON.stringify(answers)); } catch { /* חסום */ } };
  let restored = false;
  const local = loadLocal();
  if (local && typeof local === 'object' && !Object.keys(answers).length && Object.keys(local).length) { Object.assign(answers, local); restored = true; }

  let pageIndex = 0;
  const strictPages = new Set();
  let pageCtl = null;
  const savedBox = el('p', { class: 'saved-box', role: 'status' });

  let saveTimer = null, saving = false, dirty = false;
  function markSaved(stateName) {
    clear(savedBox);
    savedBox.className = `saved-box${stateName === 'failed' ? ' saved-bad' : ''}`;
    if (stateName === 'saving') savedBox.append(T.form.saving);
    else if (stateName === 'saved') savedBox.append(icon('check', { size: 16 }), T.form.savedAt(clockTime()));
    else if (stateName === 'failed') savedBox.append(T.form.saveFailed);
    else if (!draftMode) savedBox.append(T.form.localOnly);
  }
  function scheduleSave() {
    saveLocal();
    if (!draftMode) { markSaved('local'); return; }
    dirty = true;
    markSaved('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 1100);
  }
  async function saveNow() {
    if (!draftMode || saving) return;
    saving = true; dirty = false;
    try {
      const r = await api('POST', 'draft', { id, answers });
      if (Array.isArray(r.contacts)) { verified.length = 0; verified.push(...r.contacts); }
      markSaved('saved');
    } catch { markSaved('failed'); dirty = true; }
    finally { saving = false; if (dirty) { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 2500); } }
  }

  const env = {
    def, answers,
    strict: () => strictPages.has(pageIndex),
    set(itemId, value, { final = false } = {}) {
      if (value === undefined) delete answers[itemId]; else answers[itemId] = value;
      if (final) scheduleSave();
      pageCtl?.refresh();
    },
    files: {
      src: fid => `/api/apply/file?id=${encodeURIComponent(fid)}`,
      meta: fid => fileMeta.get(fid) ?? null,
      async upload(item, { filename, dataUrl }) {
        if (!draftMode) throw new ApiError(T.form.needVerifyUpload, 401);
        const r = await api('POST', 'upload', { id, itemId: item.id, filename, dataUrl });
        fileMeta.set(r.file.id, { filename: r.file.filename, mime: r.file.mime, size: r.file.size });
        answers[item.id] = r.value; saveLocal();
        return { value: r.value };
      },
      async remove(item, fileId) {
        if (!draftMode) throw new ApiError(T.errors.generic, 403);
        const r = await api('POST', 'file/remove', { id, fileId });
        fileMeta.delete(fileId);
        answers[item.id] = r.value; saveLocal();
        return { value: r.value };
      },
    },
    contacts: preview || !draftMode ? null : {
      isVerified: (kind, value) => verified.some(c => c.kind === kind && c.value === value),
      verify: (kind, value, done) => verifyContact(id, kind, value, verified, done),
    },
  };

  function drawPage() {
    const pages = pagesOf(def);
    const total = pages.length || 1;
    pageIndex = Math.max(0, Math.min(pageIndex, total - 1));
    const page = pages[pageIndex] ?? { items: [] };
    pageCtl = renderPage(page, env);
    const last = pageIndex >= total - 1;
    show(
      el('div', { class: 'form-top' },
        el('h1', { class: 'title' }, form.title),
        preview ? notice('info', T.form.preview) : savedBox),
      pageIndex === 0 && def.intro?.text ? el('div', { class: 'form-intro' }, lines(def.intro.text)) : null,
      progress(pageIndex, total),
      page.title ? el('h2', { class: 'page-title' }, page.title) : null,
      pageCtl.node,
      el('div', { class: 'form-nav' },
        pageIndex > 0 ? button(T.form.prev, () => { pageIndex -= 1; drawPage(); }, { variant: 'secondary', iconName: 'prev' }) : el('span', { class: 'spacer' }),
        button(last ? T.form.toReview : T.form.next, next, { variant: 'primary', iconName: last ? 'send' : 'next' })),
      !preview && draftMode ? el('p', { class: 'form-later' }, linkButton(T.form.later, () => laterDialog(id))) : null);
    if (restored) { announce(T.form.restored); restored = false; }
    else if (resumed && pageIndex === 0) { announce(T.form.resumed); resumed = false; }
  }

  function next() {
    strictPages.add(pageIndex);
    const bad = pageCtl.validate();
    if (bad.length) { bad[0].focus(); announce(T.form.pageErrors(bad.length)); return; }
    const total = pagesOf(def).length || 1;
    if (pageIndex < total - 1) { pageIndex += 1; drawPage(); }
    else review();
  }

  function problems() {
    const e2 = { def, answers };
    return inputItems(def).filter(it => isVisible(it, answers, def) && itemError(it, answers[it.id], e2, { strict: true }));
  }

  function review() {
    const probs = problems();
    const mustVerify = !preview && settings.verify !== 'none' && site.session?.kind !== 'invite' && !verified.length;
    const sections = reviewList(def, answers, { files: env.files, onEdit: pi => { pageIndex = pi; drawPage(); } }).filter(Boolean);
    const sendErr = el('p', { class: 'form-error', role: 'alert' });
    const botHost = el('div', { class: 'bot-host', hidden: true });
    const send = button(T.review.send, submit, { variant: 'primary', iconName: 'send', busyLabel: T.review.sending });
    async function submit() {
      sendErr.textContent = '';
      if (problems().length) { sendErr.textContent = T.form.pageErrors(problems().length); return; }
      if (mustVerify) { sendErr.textContent = T.review.notVerified; return; }
      let botToken;
      try { botToken = site.bot?.altcha ? await submitBot.token() : undefined; }
      catch (e) { sendErr.textContent = e.message; return; }
      try {
        const body = draftMode ? { id, answers, botToken } : { slug: form.slug, answers, botToken };
        const r = await api('POST', 'submit', body);
        try { sessionStorage.removeItem(localKey); } catch { /* חסום */ }
        done(r.done);
      } catch (e) {
        if (e.data?.errors) { sendErr.textContent = T.form.pageErrors(Object.keys(e.data.errors).length); }
        else sendErr.textContent = e.message;
      } finally { submitBot.reset?.(); }
    }
    const submitBot = preview ? { token: async () => undefined, reset() {} } : botCheck(botHost, site.bot?.altcha);
    show(
      el('h1', { class: 'title' }, T.review.title),
      el('p', { class: 'lead' }, T.review.lead),
      probs.length ? notice('warn', el('div', {}, el('p', { class: 'strong' }, T.review.missing),
        el('ul', { class: 'mini-list' }, probs.map(it => el('li', {}, el('button', { type: 'button', class: 'link-btn', onclick: () => jumpTo(it.id) }, it.label)))))) : null,
      el('div', { class: 'review' }, sections),
      mustVerify ? notice('warn', el('div', {}, el('p', {}, T.review.notVerified))) : null,
      preview ? notice('info', T.form.previewDone) : null,
      botHost, sendErr,
      el('div', { class: 'form-nav' },
        button(T.form.prev, () => { pageIndex = (pagesOf(def).length || 1) - 1; drawPage(); }, { variant: 'secondary', iconName: 'prev' }),
        preview ? el('span', { class: 'spacer' }) : send));
  }

  function jumpTo(itemId) {
    const pages = pagesOf(def);
    const idx = pages.findIndex(p => p.items.some(i => i.id === itemId));
    if (idx >= 0) { pageIndex = idx; strictPages.add(idx); drawPage(); }
  }

  function done(d) {
    const invite = form.kind === 'recommendation' && site.session?.kind === 'invite';
    show(el('div', { class: 'done-card' },
      el('div', { class: 'done-icon' }, icon('check', { size: 40 })),
      el('h1', { class: 'title' }, (d && d.title) || T.form.already),
      d && d.text ? el('div', { class: 'done-text' }, lines(d.text)) : null,
      el('div', { class: 'actions' },
        invite ? button(T.done.another, () => go('/'), { variant: 'primary' })
          : el('a', { class: 'btn btn-primary', href: '/sheli' }, T.done.toArea),
        el('a', { class: 'btn btn-quiet', href: '/' }, T.done.home))));
  }

  drawPage();
}

function progress(i, total) {
  return el('div', { class: 'progress' },
    el('p', { class: 'progress-label' }, T.form.step(i + 1, total)),
    el('div', { class: 'progress-track', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(total), 'aria-valuenow': String(i + 1) },
      el('div', { class: 'progress-fill', style: { inlineSize: `${Math.round(((i + 1) / total) * 100)}%` } })));
}

// אימות של פרט קשר נוסף שנכתב בטופס (לא פותח חיבור חדש)
function verifyContact(submissionId, kind, value, verified, done) {
  const dlg = dialog(T.contact.verifyTitle);
  const panel = verifyPanel({ site, fixed: { kind, value }, submissionId, lead: false, onDone: result => {
    if (Array.isArray(result?.contacts)) { verified.length = 0; verified.push(...result.contacts); }
    dlg.close();
    done?.();
  } });
  dlg.body.append(panel);
}

// "שמור והמשך אחר כך": קישור אישי לטלפון או מייל שבטופס
function laterDialog(submissionId) {
  const dlg = dialog(T.later.title);
  const status = el('p', { class: 'q-help', role: 'status' });
  const demoHost = el('div', {});
  const err = el('p', { class: 'form-error', role: 'alert' });
  const kindSel = el('select', { class: 'input', 'aria-label': T.later.where },
    el('option', { value: 'email' }, T.verify.email), el('option', { value: 'phone' }, T.verify.phone));
  const valueInput = el('input', { class: 'input ltr', dir: 'ltr', 'aria-label': T.later.where });
  dlg.body.append(
    el('p', {}, T.later.how),
    el('div', { class: 'q' }, el('div', { class: 'stack' }, kindSel, valueInput)),
    status, demoHost, err,
    el('div', { class: 'actions' }, button(T.later.send, async () => {
      err.textContent = ''; clear(demoHost);
      try {
        const r = await api('POST', 'link', { id: submissionId, kind: kindSel.value, value: valueInput.value });
        status.textContent = T.later.sent(valueInput.value);
        if (r.demoLink) demoHost.append(notice('demo', el('span', { class: 'demo-tag' }, T.common.demo), ' ', el('a', { href: r.demoLink }, T.later.demo)));
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', busyLabel: T.verify.sending })));
}

// ===== קישור אישי (‎/c?t=…‎) =====
async function openLink(token) {
  showLoading();
  if (!token) return linkBad();
  let r;
  try { r = await api('POST', 'open', { token }); }
  catch (e) { if (e.status === 410) return linkBad(); return showError(e); }
  try { site = await api('GET', 'site'); } catch { /* נמשיך */ }
  renderAccount();
  if (r.purpose === 'invite') return go('/', { replace: true });
  if (r.slug) return go(`/${r.slug}`, { replace: true });
  return go('/sheli', { replace: true });
}
function linkBad() {
  show(el('h1', { class: 'title' }, T.link.badTitle), el('p', { class: 'lead' }, T.link.badText),
    el('p', { class: 'actions' }, el('a', { class: 'btn btn-primary', href: '/sheli' }, T.link.signIn)));
}

// ===== האזור האישי (‎/sheli‎) =====
async function myArea() {
  if (!site.session) return signIn();
  if (site.session.kind === 'invite') return go('/', { replace: true });
  showLoading();
  let data;
  try { data = await api('GET', 'mine'); } catch (e) { return showError(e); }
  renderMine(data);
}
function signIn() {
  const panel = verifyPanel({ site, onDone: async () => {
    try { site = await api('GET', 'site'); } catch { /* נמשיך */ }
    renderAccount();
    await myArea();
  } });
  show(el('h1', { class: 'title' }, T.mine.signIn), el('p', { class: 'lead' }, T.mine.signInText), panel, backHome());
}
function renderMine(data) {
  const items = data.items ?? [];
  const applicant = site?.forms?.find(f => f.kind === 'applicant');
  show(
    el('h1', { class: 'title' }, T.mine.title),
    el('p', { class: 'lead' }, T.mine.lead),
    items.length ? el('div', { class: 'mine-list' }, items.map(it => mineCard(it, () => myArea())))
      : notice('info', el('div', {}, el('p', { class: 'strong' }, T.mine.empty), el('p', {}, T.mine.emptyText))),
    applicant && applicant.open ? el('p', { class: 'actions' }, el('a', { class: 'btn btn-primary', href: `/${applicant.slug}` }, T.mine.startNew)) : null);
}
function mineCard(item, reload) {
  const sent = item.status === 'submitted';
  const head = el('div', { class: 'mine-head' },
    el('h2', { class: 'mine-title' }, item.kind === 'recommendation' ? T.mine.recOf(item.name) : item.title),
    el('span', { class: `chip ${sent ? 'chip-done' : 'chip-draft'}` }, sent ? T.mine.sent : T.mine.draft));
  const body = el('div', { class: 'mine-body' });
  if (!sent) {
    body.append(el('p', { class: 'q-help' }, item.updatedAt ? T.mine.savedOn(hebDay(item.updatedAt)) : ''),
      el('p', { class: 'q-help' }, T.mine.missingCount((item.missing ?? []).length)),
      el('div', { class: 'actions' }, el('a', { class: 'btn btn-primary', href: `/${item.slug}` }, T.mine.continue)));
  } else {
    if (item.conditions?.items?.length) body.append(conditionsBlock(item.conditions));
    if (item.file) body.append(fileStatus(item.file));
    if ((item.requests ?? []).length) body.append(requestsBlock(item, reload));
    const canComplete = (item.editable ?? []).length > 0;
    body.append(el('div', { class: 'actions' },
      canComplete ? button(T.mine.view, () => completeDialog(item, reload), { variant: 'secondary', iconName: 'edit' }) : null,
      button(T.mine.copyShow, () => viewDialog(item), { variant: 'quiet' })));
    if (item.canMessage) body.append(messageBox(item));
  }
  return el('article', { class: 'mine-card' }, head, body);
}
function fileStatus(file) {
  const yes = (cond, label) => el('li', { class: cond ? 'fs-done' : 'fs-wait' }, icon(cond ? 'check' : 'circle', { size: 16 }), label);
  const received = el('ul', { class: 'fs-list' },
    yes(!!file.questionnaireAt, file.questionnaireAt ? T.mine.qDone(hebDay(file.questionnaireAt)) : T.mine.qDone('')),
    yes(file.recommendation, file.recommendation ? T.mine.recDone : T.mine.recWait),
    yes(file.verified, file.verified ? T.mine.verifiedDone : T.mine.verifiedWait),
    yes(file.photo, file.photo ? T.mine.photoDone : T.mine.photoWait),
    file.office !== null ? yes(file.office, file.office ? T.mine.officeDone : T.mine.officeWait) : null);
  const bits = [];
  if (file.decision) bits.push(el('p', {}, el('span', { class: 'strong' }, `${T.mine.decision}: `), file.decision.label));
  return el('div', { class: 'file-status' },
    el('p', { class: 'fs-head' }, T.mine.statusTitle), file.no ? el('p', { class: 'q-help' }, T.mine.number(file.no)) : null, received, bits);
}
// ===== תנאי הקבלה של המועמד: תמיד מוצגים לו, כי הוא צריך לעמוד בהם =====
// תנאים לחתימה: הנוסח המלא, שם החותם, סימון הסכמה וכפתור (אחרי החתימה: מי חתם ומתי, והנוסח שנחתם).
// משכון ותנאים אחרים: לידיעה בלבד (משכון: עם הסכום); ההנהלה מסמנת כשמולאו.
const MONEY = { ILS: '₪', USD: '$' };
const moneyText = (amount, currency) => `${MONEY[currency] ?? '₪'}${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
/** תאריך עברי ושעה לפי השעון של המכשיר */
function localStamp(iso) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  return `${hebrewDate(new Intl.DateTimeFormat('en-CA').format(at))}, ${clockTime(at)}`;
}
function conditionsBlock(data) {
  const lead = el('p', { class: 'q-help' });
  const block = el('section', { class: 'sign-block', 'aria-label': T.cond.title }, el('h3', { class: 'sign-heading' }, T.cond.title), lead);
  const cards = el('div', { class: 'sign-cards' });
  const paint = conditions => {
    const open = conditions.filter(c => c.state === 'open');
    lead.textContent = !open.length ? T.cond.allDone : open.some(c => c.signable) ? T.cond.leadSign : T.cond.lead;
    clear(cards).append(...conditions.map(c => (c.signed ? signedCard(c) : c.signable ? signCard(c) : infoCard(c))));
  };
  /** משכון או תנאי אחר: מה צריך, ואם כבר מולא */
  function infoCard(c) {
    const done = c.state === 'done';
    const deposit = c.kind === 'deposit';
    const amount = deposit && c.amount != null ? moneyText(c.amount, c.currency) : null;
    const title = c.title || (deposit ? T.cond.deposit : c.kind === 'terms' ? T.sign.title : T.cond.other);
    return el('article', { class: `sign-card cond-info${done ? ' is-signed' : ''}`, dataset: { id: c.id } },
      el('div', { class: 'sign-head' }, el('h4', { class: 'sign-title' }, title),
        el('span', { class: `chip ${done ? 'chip-done' : 'chip-draft'}` }, done ? icon('check', { size: 16 }) : null, done ? (deposit ? T.cond.depositDone : T.cond.done) : T.cond.open)),
      amount ? el('p', { class: 'cond-amount' }, `${T.cond.amount}: `, el('bdi', {}, amount)) : null,
      done ? el('p', { class: 'sign-done' }, deposit ? T.cond.depositGiven(hebDay(c.doneAt)) : T.cond.doneOn(hebDay(c.doneAt)))
        : el('p', { class: 'q-help' }, deposit ? T.cond.depositHow : c.kind === 'terms' ? T.cond.termsHow : T.cond.otherHow));
  }
  // כרטיס לחתימה. אחרי שהחתימה נשמרה, הכרטיסים מצוירים מחדש במקום (בלי טעינה של כל הדף ובלי קפיצה של הגלילה)
  function signCard(c) {
    const nameId = uid('sgn');
    const nameHintId = uid('sgh');
    const nameInput = el('input', { class: 'input', id: nameId, type: 'text', autocomplete: 'name', maxlength: 120, 'aria-describedby': nameHintId });
    const agree = el('input', { type: 'checkbox' });
    const err = el('p', { class: 'form-error', role: 'alert' });
    const botHost = el('div', { class: 'bot-host', hidden: true });
    let bot = null;
    const terms = el('div', { class: 'sign-terms', tabindex: '0', role: 'region', 'aria-label': `${T.sign.terms}: ${c.title}` }, c.terms);
    const submit = button(T.sign.sign, async () => {
      err.textContent = '';
      nameInput.removeAttribute('aria-invalid');
      const name = nameInput.value.replace(/\s+/g, ' ').trim();
      if (name.length < 2) { err.textContent = T.sign.needName; nameInput.setAttribute('aria-invalid', 'true'); nameInput.focus(); return; }
      if (!agree.checked) { err.textContent = T.sign.needAgree; agree.focus(); return; }
      bot ??= botCheck(botHost, site.bot?.altcha);
      let botToken;
      try { botToken = site.bot?.altcha ? await bot.token() : undefined; } catch (e) { err.textContent = e.message; return; }
      try {
        const r = await api('POST', 'condition/sign', { applicantId: data.applicantId, conditionId: c.id, name, agree: true, botToken });
        paint(r.conditions ?? []);
        announce(T.sign.thanks);
        [...cards.children].find(n => n.dataset.id === c.id)?.focus();
      } catch (e) {
        if (e.data?.errors?.name) { nameInput.setAttribute('aria-invalid', 'true'); nameInput.focus(); }
        err.textContent = e.message;
      } finally { bot?.reset?.(); }
    }, { variant: 'primary', iconName: 'pen', busyLabel: T.sign.signing });
    return el('article', { class: 'sign-card', dataset: { id: c.id } },
      el('div', { class: 'sign-head' }, el('h4', { class: 'sign-title' }, c.title || T.sign.title),
        el('span', { class: 'chip chip-draft' }, c.signer === 'student' ? T.sign.forStudent : T.sign.forParent)),
      terms,
      el('div', { class: 'q' }, el('label', { class: 'q-label', for: nameId }, T.sign.name), nameInput,
        el('p', { class: 'q-help', id: nameHintId }, c.signer === 'student' ? T.sign.nameHintStudent : T.sign.nameHintParent)),
      el('label', { class: 'consent' }, agree, el('span', { class: 'consent-text' }, T.sign.agree)),
      botHost, err, el('div', { class: 'actions' }, submit));
  }
  function signedCard(c) {
    // מתי נחתם: לפי השעון של המכשיר (מי שחתם רואה את השעה שבה חתם)
    const when = localStamp(c.signed.at);
    return el('article', { class: 'sign-card is-signed', tabindex: '-1', dataset: { id: c.id } },
      el('div', { class: 'sign-head' }, el('h4', { class: 'sign-title' }, c.title || T.sign.title),
        el('span', { class: 'chip chip-done' }, icon('check', { size: 16 }), T.sign.signed)),
      el('p', { class: 'sign-done' }, T.sign.signedBy(c.signed.name, T.sign.role(c.signed.role), when)),
      el('div', { class: 'actions' }, button(T.sign.showSigned, () => {
        const dlg = dialog(T.sign.signedTitle, { wide: true });
        dlg.body.append(el('p', { class: 'q-help' }, T.sign.signedBy(c.signed.name, T.sign.role(c.signed.role), when)),
          el('div', { class: 'sign-terms sign-terms-full' }, c.terms));
      }, { variant: 'quiet', size: 'sm', iconName: 'file' })));
  }
  paint(data.items);
  block.append(cards);
  return block;
}

function requestsBlock(item, reload) {
  return el('div', { class: 'req-block' }, notice('warn', el('div', {},
    el('p', { class: 'strong' }, T.mine.requestsTitle),
    el('ul', { class: 'mini-list' }, item.requests.map(r => el('li', {}, r.text || T.mine.requestsTitle))),
    el('div', { class: 'actions' }, button(T.mine.completeTitle, () => completeDialog(item, reload), { variant: 'primary', iconName: 'edit' })))));
}
async function viewDialog(item) {
  const dlg = dialog(T.mine.copyTitle, { wide: true });
  dlg.body.append(el('p', { class: 'loading' }, T.common.loading));
  try {
    const full = await api('GET', `submission?id=${item.id}`);
    const files = { src: fid => `/api/apply/file?id=${encodeURIComponent(fid)}`, meta: fid => (full.files ?? []).find(f => f.id === fid) ?? null };
    clear(dlg.body).append(el('div', { class: 'review' }, reviewList(full.definition, full.answers, { files }).filter(Boolean)));
  } catch (e) { clear(dlg.body).append(notice('error', e.message)); }
}
async function completeDialog(item, reload) {
  const dlg = dialog(T.mine.completeTitle, { wide: true });
  dlg.body.append(el('p', { class: 'loading' }, T.common.loading));
  let full;
  try { full = await api('GET', `submission?id=${item.id}`); } catch (e) { clear(dlg.body).append(notice('error', e.message)); return; }
  const def = full.definition;
  const editable = new Set(full.editable ?? []);
  if (!editable.size) { clear(dlg.body).append(notice('info', T.mine.nothingToComplete)); return; }
  const answers = { ...full.answers };
  const patch = {};
  const fileMeta = new Map((full.files ?? []).map(f => [f.id, { filename: f.filename, mime: f.mime, size: f.size }]));
  const env = {
    def, answers, strict: () => true,
    set(itemId, value) { if (value === undefined) delete answers[itemId]; else answers[itemId] = value; patch[itemId] = answers[itemId]; },
    files: {
      src: fid => `/api/apply/file?id=${encodeURIComponent(fid)}`,
      meta: fid => fileMeta.get(fid) ?? null,
      async upload(it, { filename, dataUrl }) {
        const r = await api('POST', 'upload', { id: item.id, itemId: it.id, filename, dataUrl });
        fileMeta.set(r.file.id, { filename: r.file.filename }); answers[it.id] = r.value; patch[it.id] = r.value;
        return { value: r.value };
      },
      async remove() { throw new ApiError(T.errors.generic, 403); },
    },
    contacts: null,
  };
  const fields = [];
  const list = el('div', { class: 'q-grid' });
  for (const it of inputItems(def)) {
    if (!editable.has(it.id)) continue;
    const field = createField(it, env);
    fields.push(field);
    list.append(field.node);
  }
  const err = el('p', { class: 'form-error', role: 'alert' });
  clear(dlg.body).append(
    el('p', { class: 'q-help' }, T.mine.completeLead), list, err,
    el('div', { class: 'actions' }, button(T.mine.completeSend, async () => {
      err.textContent = '';
      const bad = fields.filter(f => f.validate(true));
      if (bad.length) { bad[0].focus(); return; }
      if (!Object.keys(patch).length) { dlg.close(); return; }
      try { await api('POST', 'complete', { id: item.id, answers: patch }); dlg.close(); announce(T.mine.completeSent); reload?.(); }
      catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', busyLabel: T.review.sending })));
}
function messageBox(item) {
  const ta = el('textarea', { class: 'input', rows: 3, maxlength: 2000, 'aria-label': T.mine.messageLabel });
  const status = el('p', { class: 'q-help', role: 'status' });
  return el('div', { class: 'msg-box' },
    el('label', { class: 'q-label' }, T.mine.messageTitle), el('p', { class: 'q-help' }, T.mine.messageHint), ta, status,
    el('div', { class: 'actions' }, button(T.mine.messageSend, async () => {
      const text = ta.value.trim();
      if (!text) return;
      try { await api('POST', 'message', { id: item.id, text }); ta.value = ''; status.textContent = T.mine.messageSent; }
      catch (e) { status.textContent = e.message; }
    }, { variant: 'secondary', busyLabel: T.review.sending })));
}

// ===== הזמנת ממליץ =====
async function inviteHome() {
  showLoading();
  let data;
  try { data = await api('GET', 'invite'); } catch (e) { if (e.status === 401) { try { site = await api('GET', 'site'); } catch { /* נמשיך */ } return showError(e); } return showError(e); }
  const open = data.form?.open;
  const rows = data.students.map(s => el('div', { class: 'inv-row' },
    el('div', { class: 'inv-main' }, el('span', { class: 'inv-name' }, `${s.lastName} ${s.firstName}`.trim()), s.yeshiva ? el('span', { class: 'inv-sub' }, s.yeshiva) : null),
    s.done ? el('span', { class: 'chip chip-done' }, icon('check', { size: 16 }), T.invite.done)
      : open ? button(s.draftId ? T.invite.resume : T.invite.fill, () => startForm(data.form.slug, { forApplicant: s.id }), { variant: 'primary', size: 'sm' })
        : el('span', { class: 'chip chip-draft' }, T.invite.closed)));
  const allDone = data.students.length && data.students.every(s => s.done);
  show(
    el('h1', { class: 'title' }, T.invite.hello(data.recommender?.name)),
    el('p', { class: 'lead' }, T.invite.lead),
    allDone ? notice('info', T.invite.allDone) : null,
    el('div', { class: 'inv-list' }, rows),
    el('p', { class: 'q-help' }, T.invite.note));
}

// ===== הפעלה =====
async function boot() {
  try { site = await api('GET', 'site'); }
  catch (e) { show(notice('error', e.message || T.errors.generic)); return; }
  renderAccount();
  renderFoot();
  route();
}
boot();
