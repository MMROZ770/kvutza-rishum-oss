// מסך הבוט ← ערוץ הרבנים: הרשמה עצמית באיבנט (round 11, bot-selfreg). מי שנרשם בעצמו לקבוצה באיבנט שבמעקב: השם שכתב מזוהה מול
// התלמידים (ראשי תיבות, קיצורים, כינויים, ישיבת המוצא שבשם) והמספר נוסף לכרטיס שלו. התאמה אחת ודאית מתבצעת לבד; כל השאר ממתין כאן
// לבדיקה, עם התלמידים המתאימים ולחיצה אחת ("להוסיף ל..." / "לדחות"). כל התנהגות היא הגדרה עם ברירת מחדל והסבר קצר.
import { el, api, load, icon, button, field, input, select, toast, emptyState, hebrewDateTime } from '../ui.mjs';
import { href, param } from '../nav.mjs';
import { switchRow, savedText, saveConfig } from './bot.mjs';
import { SELFREG_HAS_PHONE, SELFREG_ALT_TAKEN, SELFREG_EXISTING, SELFREG_CONFIDENCE, SELFREG_CHANNELS, SELFREG_TEXTS, SELFREG_STATE, SELFREG_IGNORE, SELFREG_NO_MATCH, SELFREG_REASONS, BOT_MODELS } from '../bot-shared.mjs';

const sub = (title, ...children) => el('div', { class: 'bt-ph-sub' }, el('h3', {}, title), ...children);
const STATE_PILL = { applied: 'pill-present', same: 'pill-none', noted: 'pill-late', dismissed: 'pill-none', review: 'pill-late' };
const pct = n => `${Math.round((n ?? 0) * 100)}%`;
const telLink = phone => (phone ? el('a', { href: `tel:${phone.replace(/-/g, '')}`, dir: 'ltr', class: 'bt-sr-tel' }, phone) : el('span', { class: 'muted' }, 'בלי מספר'));
const FIELD_WORD = { phone: 'כטלפון הראשי', phone_alt: 'כטלפון הנוסף', note: 'בהערה בתיק' };
let scrolledFor = null;      // /bot/staff?section=selfreg scrolls here once (a refresh of the same address does not move the scroll)

/** buttons in a row: one is pressed (as in the phones section) */
function seg(options, value, onPick, label) {
  const wrap = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': label });
  for (const [k, text, hint] of options) {
    const b = el('button', { type: 'button', 'aria-pressed': String(value === k), title: hint ?? '' }, text);
    b.addEventListener('click', async () => { if (b.getAttribute('aria-pressed') === 'true') return; if (await onPick(k)) for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === b)); });
    wrap.append(b);
  }
  return wrap;
}
/** a segmented choice with its hint under it, the hint following the choice */
function choice(label, options, value, onPick) {
  const hint = el('p', { class: 'field-hint' }, options.find(o => o[0] === value)?.[2] ?? '');
  const s = seg(options, value, async k => { const ok = await onPick(k); if (ok) hint.textContent = options.find(o => o[0] === k)?.[2] ?? ''; return ok; }, label);
  return el('div', { class: 'field' }, el('span', { class: 'bt-sr-label' }, label), s, hint);
}

export default async function selfregSection(state) {
  const S = () => state.cfg.selfreg;
  const save = patch => saveConfig(state, { selfreg: patch });
  let data;
  const head = el('header', { class: 'card-head' }, el('h2', {}, 'הרשמה עצמית באיבנט'));
  try { data = await load('/api/bot/selfreg', { fresh: true }); }
  catch (e) { return el('section', { class: 'card bt-section bt-selfreg', id: 'bot-selfreg' }, head, el('div', { class: 'card-body' }, el('p', { class: 'notice bt-notice', role: 'alert' }, icon('alert', { size: 18 }), `לא נטען: ${e.message}`))); }
  const groupName = id => data.evantGroups?.find(g => g.id === id)?.name ?? null;

  // ===== הקבוצות שבמעקב =====
  const chips = el('div', { class: 'bt-ph-chips' });
  const setGroups = async list => { if (await save({ groups: list })) { renderChips(); return true; } return false; };
  function renderChips() {
    const ids = S().groups;
    chips.replaceChildren(...(ids.length ? ids.map(id => {
      const name = groupName(id);
      const unknown = !!data.evantGroups && !name;
      return el('span', { class: `bt-ph-chip${unknown ? ' bt-ph-chip-bad' : ''}`, title: unknown ? 'הקבוצה לא נמצאה באיבנט' : '' },
        el('span', { dir: 'auto' }, name ? `${name} (${id})` : `קבוצה ${id}${unknown ? ' · לא נמצאה' : ''}`),
        el('button', { type: 'button', class: 'bt-ph-chip-x', 'aria-label': `הסרת ${name ?? id}`, onclick: () => setGroups(S().groups.filter(x => x !== id)) }, icon('x', { size: 14 })));
    }) : [el('span', { class: 'muted small' }, 'עוד לא נבחרה קבוצה: בלי קבוצה אין מעקב.')]));
    adderBox.replaceChildren(adder());
  }
  const adderBox = el('div', { class: 'bt-sr-adder' });
  function adder() {
    const add = id => { if (Number.isInteger(id) && id > 0 && !S().groups.includes(id)) setGroups([...S().groups, id]); };
    if (data.evantGroups?.length) {
      return select([['', 'הוספת קבוצה…'], ...data.evantGroups.filter(g => !S().groups.includes(g.id)).map(g => [g.id, `${g.name} (${g.id})${g.members != null ? ` · ${g.members}` : ''}`])],
        { 'aria-label': 'הוספת קבוצה למעקב', class: 'input bt-ph-add', onchange: e => add(Number(e.target.value)) });
    }
    const num = input({ type: 'number', min: 1, inputmode: 'numeric', placeholder: 'מספר קבוצה', class: 'input bt-ph-num', 'aria-label': 'מספר קבוצה באיבנט' });
    return el('div', { class: 'bt-ph-add-row' }, num, button('הוספה', () => add(Number(num.value)), { size: 'sm', iconName: 'plus' }));
  }
  renderChips();
  const every = input({ type: 'number', min: 5, max: 1440, value: S().pollMinutes, inputmode: 'numeric', class: 'input bt-num', 'aria-label': 'כל כמה דקות' });
  every.addEventListener('change', () => { const n = Number(every.value); if (Number.isInteger(n) && n >= 5 && n <= 1440) save({ pollMinutes: n }); else { every.value = S().pollMinutes; toast('מספר דקות בין 5 ל־1440', { kind: 'error' }); } });
  const perPoll = input({ type: 'number', min: 1, max: 500, value: S().perPoll, inputmode: 'numeric', class: 'input bt-num', 'aria-label': 'בכל בדיקה' });
  perPoll.addEventListener('change', () => { const n = Number(perPoll.value); if (Number.isInteger(n) && n >= 1 && n <= 500) save({ perPoll: n }); else { perPoll.value = S().perPoll; toast('מספר בין 1 ל־500', { kind: 'error' }); } });
  const numInput = (key, min, max, label, msg) => {
    const box = input({ type: 'number', min, max, value: S()[key], inputmode: 'numeric', class: 'input bt-num', 'aria-label': label });
    box.addEventListener('change', () => { const n = Number(box.value); if (Number.isInteger(n) && n >= min && n <= max) save({ [key]: n }); else { box.value = S()[key]; toast(msg, { kind: 'error' }); } });
    return box;
  };
  const aiMin = numInput('aiConfidence', 50, 100, 'ודאות מינימלית של ה־AI', 'אחוז בין 50 ל־100');
  const aiList = numInput('aiShortlist', 2, 20, 'מועמדים ל־AI', 'מספר בין 2 ל־20');
  const aiModel = select([['', `כמו ערוץ התלמידים (${BOT_MODELS.find(m => m[0] === data.studentsModel)?.[1] ?? data.studentsModel})`], ...BOT_MODELS.map(([k, l]) => [k, l])],
    { value: S().aiModel, 'aria-label': 'המודל של ההתאמה', class: 'input', onchange: e => save({ aiModel: e.target.value }) });
  const promptBox = el('div', {});
  const renderPrompt = () => promptBox.replaceChildren(savedText(S().aiPrompt, v => save({ aiPrompt: v }), { rows: 7, maxlength: 4000, label: 'ההנחיות ל־AI' }));
  renderPrompt();
  const promptReset = button('שחזור ברירת המחדל', async () => { if (await save({ aiPrompt: '' })) renderPrompt(); }, { size: 'sm', variant: 'quiet' });
  const lastLine = el('p', { class: 'muted small bt-sr-last', role: 'status' });
  const showLast = () => {
    const l = data.last;
    lastLine.textContent = data.lastPollAt ? `בדיקה אחרונה: ${hebrewDateTime(data.lastPollAt)}${l ? ` · ${l.seen ?? 0} חברים בקבוצות, ${l.handled ?? 0} חדשים טופלו (${l.applied ?? 0} נוספו, ${l.review ?? 0} לבדיקה)${l.baseline ? `, ${l.baseline} סומנו כ"היו מראש"` : ''}${(Array.isArray(l.errors) ? l.errors.length : l.errors) ? ' · קריאה מאיבנט נכשלה' : ''}` : ''}` : 'עוד לא נבדק.';
  };
  showLast();
  const checkNow = button('לבדוק עכשיו', async () => {
    try { const r = await api('POST', '/api/bot/selfreg/poll', {}); Object.assign(data, r, { lastPollAt: r.result.at, last: r.result }); showLast(); renderLists(); toast(`נבדק: ${r.result.handled} חדשים (${r.result.applied} נוספו לכרטיס, ${r.result.review} לבדיקה)`); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  }, { size: 'sm', variant: 'secondary', iconName: 'refresh', busyLabel: 'בודק…' });

  // ===== מי מקבל הודעה =====
  const managers = data.managers ?? [];
  const picked = new Set(S().users);
  const boxes = managers.map(u => {
    const b = el('input', { type: 'checkbox', checked: picked.has(u.id), 'aria-label': u.name });
    b.addEventListener('change', async () => { b.disabled = true; const next = new Set(S().users); if (b.checked) next.add(u.id); else next.delete(u.id); if (!(await save({ users: [...next] }))) b.checked = !b.checked; b.disabled = false; });
    return { u, b };
  });
  const setAll = async on => { if (await save({ users: on ? managers.map(u => u.id) : [] })) for (const x of boxes) x.b.checked = on; };
  const channelBoxes = SELFREG_CHANNELS.map(([k, label]) => {
    const b = el('input', { type: 'checkbox', checked: S().channels.includes(k), 'aria-label': label });
    b.addEventListener('change', async () => {
      const next = SELFREG_CHANNELS.map(c => c[0]).filter(c => (c === k ? b.checked : S().channels.includes(c)));
      if (!next.length) { b.checked = true; toast('צריך לפחות דרך אחת', { kind: 'error' }); return; }
      b.disabled = true; if (!(await save({ channels: next }))) b.checked = !b.checked; b.disabled = false;
    });
    return el('label', { class: 'check bt-ph-user' }, b, el('span', {}, label));
  });

  const alertBox = el('div', { class: 'bt-sr-alert', hidden: S().noMatch === 'review' });

  // ===== לבדיקה, עדכונים אוטומטיים אחרונים, טיפול ידני =====
  const reviewBox = el('div', { class: 'bt-sr-list' });
  const recentBox = el('div', { class: 'bt-sr-list' });
  const manualBox = el('div', { class: 'bt-sr-list' });
  const manualTitle = el('summary', {});
  const reviewTitle = el('h3', {});
  const take = r => { data.review = r.review; data.recent = r.recent; data.manual = r.manual ?? []; data.counts = r.counts; renderLists(); };
  async function act(path, body, done) {
    try { const r = await api('POST', path, body); take(r); if (done) toast(done(r)); }
    catch (e) { toast(e.message, { kind: 'error', duration: 8000 }); }
  }
  function candidateRow(item, c) {
    const phones = [c.phone, c.phoneAlt].filter(Boolean);
    return el('li', { class: 'bt-sr-cand' },
      el('div', { class: 'bt-sr-cand-main' },
        el('a', { href: href(`/student/${encodeURIComponent(c.id)}`), class: 'bt-sr-cand-name' }, c.name),
        el('span', { class: 'muted small' }, [c.yeshiva, c.group].filter(Boolean).join(' · ')),
        el('span', { class: 'muted small' }, ...(phones.length ? ['בכרטיס: ', ...phones.flatMap((x, i) => [i ? ', ' : null, el('bdi', { dir: 'ltr' }, x)].filter(Boolean))] : ['אין טלפון בכרטיס'])),
        c.mismatch ? el('span', { class: 'tag bt-sr-tag-bad', title: 'בשם באיבנט כתובה ישיבה או קבוצה אחרת משלו' }, 'מקום אחר') : null,
        c.ai ? el('span', { class: 'tag bt-sr-tag-ai', title: 'ה־AI הציע אותו, בוודאות נמוכה מהסף שבהגדרות' }, `הצעת AI ${pct(c.score)}`)
          : el('span', { class: 'muted small', title: 'מידת ההתאמה של השם' }, pct(c.score))),
      button('להוסיף לכרטיס', () => act('/api/bot/selfreg/apply', { id: item.id, studentId: c.id }, r => (r.state === 'same' ? 'המספר כבר היה בכרטיס' : r.state === 'noted' ? 'נרשם בהערה בתיק' : `נוסף לכרטיס של ${c.name}`)),
        { size: 'sm', variant: 'secondary', busyLabel: 'מוסיף…', ariaLabel: `להוסיף את המספר לכרטיס של ${c.name}` }));
  }
  function reviewItem(item) {
    const cands = el('ul', { class: 'bt-sr-cands' }, item.candidates.length ? item.candidates.map(c => candidateRow(item, c)) : el('li', { class: 'muted small' }, 'אין תלמיד מתאים. אפשר לחפש בשם אחר.'));
    const q = input({ type: 'search', placeholder: 'שם אחר…', class: 'input bt-sr-q', 'aria-label': `חיפוש תלמיד אחר עבור ${item.name ?? item.phone}` });
    const search = async () => {
      try { const r = await load(`/api/bot/selfreg/candidates?id=${item.id}&q=${encodeURIComponent(q.value.trim())}`, { fresh: true }); cands.replaceChildren(...(r.candidates.length ? r.candidates.map(c => candidateRow(item, c)) : [el('li', { class: 'muted small' }, 'לא נמצא תלמיד בשם הזה.')])); }
      catch (e) { toast(e.message, { kind: 'error' }); }
    };
    q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    return el('li', { class: 'bt-sr-item' },
      el('div', { class: 'bt-sr-item-head' },
        el('strong', { dir: 'auto', class: 'bt-sr-name' }, item.name ?? 'בלי שם'), telLink(item.phone),
        el('span', { class: 'pill pill-late' }, item.reasonLabel ?? 'לבדיקה'),
        el('span', { class: 'muted small' }, `${hebrewDateTime(item.at)}${item.source === 'webhook' ? ' · מההצטרפות' : ''}`)),
      item.detail?.owner ? el('p', { class: 'small bt-sr-owner' }, icon('alert', { size: 16 }), `המספר שייך ל${item.detail.owner}`) : null,
      item.shared.length ? el('p', { class: 'small muted' }, `המספר כבר בכרטיס של ${item.shared.join(', ')} (מותר: הכרטיס שלו לא משתנה)`) : null,
      item.detail?.aiAsked ? el('p', { class: 'small muted bt-sr-ai' }, icon('sparkles', { size: 14 }), `AI: ${item.detail.aiAsked.error ?? item.detail.aiAsked.reason ?? 'לא נמצאה התאמה'}`) : null,
      item.detail?.undone ? el('p', { class: 'small muted' }, 'הכרטיס חזר למה שהיה. אפשר לבחור תלמיד אחר או לדחות.') : null,
      cands,
      el('div', { class: 'bt-sr-item-foot' }, el('div', { class: 'bt-ph-add-row bt-sr-search' }, q, button('חיפוש', search, { size: 'sm', variant: 'quiet', iconName: 'search' })),
        button('לדחות', () => act('/api/bot/selfreg/dismiss', { id: item.id }, () => 'נדחה: הכרטיסים לא השתנו'), { size: 'sm', variant: 'quiet', busyLabel: 'דוחה…' })));
  }
  function recentItem(item) {
    const m = item.detail?.mapping;
    const ai = item.detail?.ai;
    return el('li', { class: 'bt-sr-done' },
      el('span', { class: `pill ${STATE_PILL[item.state] ?? 'pill-none'}` }, item.alertOnly ? 'נשלחה התראה' : SELFREG_STATE[item.state] ?? item.state),
      item.match === 'ai' ? el('span', { class: 'tag bt-sr-tag-ai', title: ai?.reason ?? '' }, `${S().texts.aiAudit} ${pct(ai?.confidence)}`) : item.match === 'code' && item.state === 'applied' ? el('span', { class: 'tag' }, S().texts.codeAudit) : null,
      el('span', { dir: 'auto' }, item.name ?? ''), telLink(item.phone),
      item.student ? el('span', {}, '← ', el('a', { href: href(`/student/${encodeURIComponent(item.student.id)}`) }, item.student.name)) : null,
      el('span', { class: 'muted small' }, [item.detail?.field ? FIELD_WORD[item.detail.field] : null, item.decidedBy ? `על ידי ${item.decidedBy}` : item.state === 'dismissed' ? null : 'אוטומטית', hebrewDateTime(item.updatedAt)].filter(Boolean).join(' · ')),
      m ? el('span', { class: `small ${m.state === 'done' ? 'muted' : 'bt-sr-warn'}` }, m.state === 'done' ? `קבוצות באיבנט: ${m.added?.length ? `צורף ל־${m.added.length}` : 'כבר בכולן'}` : `קבוצות באיבנט: ${m.why ?? 'לא בוצע'}`) : null,
      m && m.state !== 'done' ? button('לצרף שוב', () => act('/api/bot/selfreg/map', { id: item.id }, r => (r.ok ? 'צורף לקבוצות' : 'עדיין לא צורף (הסיבה ברשימה)')), { size: 'sm', variant: 'quiet', busyLabel: 'מצרף…' }) : null,
      item.alertOnly ? el('span', { class: 'small muted' }, item.reasonLabel ?? '') : null,
      ai?.reason ? el('span', { class: 'small muted bt-sr-ai' }, icon('sparkles', { size: 14 }), ai.reason) : null,
      item.shared.length ? el('span', { class: 'small muted' }, `גם בכרטיס של ${item.shared.join(', ')}`) : null,
      el('span', { class: 'bt-sr-done-actions' },
        item.canUndo ? button('לבטל', () => act('/api/bot/selfreg/undo', { id: item.id }, () => 'בוטל: הכרטיס חזר למה שהיה, והמספר חזר לבדיקה'), { size: 'sm', variant: 'quiet', iconName: 'undo', busyLabel: 'מבטל…', ariaLabel: `לבטל את העדכון של ${item.student?.name ?? ''}` }) : null,
        item.alertOnly ? button('להחזיר לבדיקה', () => act('/api/bot/selfreg/reopen', { id: item.id }, () => 'הוחזר לרשימת הבדיקה'), { size: 'sm', variant: 'quiet', busyLabel: 'מחזיר…' }) : null));
  }
  function renderLists() {
    reviewTitle.textContent = data.review.length ? `ממתינים לבדיקה (${data.review.length})` : 'ממתינים לבדיקה';
    reviewBox.replaceChildren(data.review.length ? el('ul', { class: 'bt-sr-items' }, data.review.map(reviewItem)) : emptyState('check', 'אין מה לבדוק', 'מספר שלא זוהה בוודאות לתלמיד אחד יופיע כאן, עם התלמידים המתאימים.'));
    recentBox.replaceChildren(data.recent.length ? el('ul', { class: 'bt-sr-dones' }, data.recent.map(recentItem)) : el('p', { class: 'muted small' }, 'עוד אין עדכונים אוטומטיים.'));
    const manual = data.manual ?? [];
    manualTitle.textContent = `טיפול ידני אחרון (${manual.length})`;
    manualBox.replaceChildren(manual.length ? el('ul', { class: 'bt-sr-dones' }, manual.map(recentItem)) : el('p', { class: 'muted small' }, 'עוד לא טופל מספר במסך.'));
  }
  renderLists();

  const texts = el('details', { class: 'bt-ph-more' }, el('summary', {}, 'נוסחים'),
    el('p', { class: 'field-hint' }, 'ממלאי מקום: {מספר} {פירוט} {קישור} בהודעה למנהלים; {שם_באיבנט} {טלפון} בהערה בתיק.'),
    el('div', { class: 'bt-texts' }, Object.entries(SELFREG_TEXTS).map(([k, [label]]) => field(label, savedText(S().texts[k], v => save({ texts: { [k]: v } }), { rows: k === 'notice' ? 4 : k.endsWith('Audit') ? 1 : 2, maxlength: 600, label })))),
    el('p', { class: 'field-hint' }, 'למה מספר לא הותאם (ברשימת הבדיקה ובהתראה):'),
    el('div', { class: 'bt-texts' }, Object.entries(SELFREG_REASONS).map(([k, [label]]) => field(label, savedText(S().reasons[k], v => save({ reasons: { [k]: v } }), { rows: 1, maxlength: 600, label })))));

  const here = location.pathname + location.search;
  const wanted = param('section') === 'selfreg' && scrolledFor !== here;
  scrolledFor = param('section') === 'selfreg' ? here : null;
  const node = el('section', { class: 'card bt-section bt-selfreg', id: 'bot-selfreg' }, head,
    el('div', { class: 'card-body' },
      el('p', { class: 'field-hint bt-section-hint' }, 'מי שנרשם בעצמו לקבוצה באיבנט שבמעקב: השם שכתב מזוהה מול התלמידים (גם ראשי תיבות, קיצורים, כינויים, וישיבת המוצא או הקבוצה שכתב ליד השם), והמספר נוסף לכרטיס שלו. קודם לפי הקוד; כשאין תלמיד אחד ודאי, ה־AI בוחר מתוך רשימה קצרה של מועמדים, והתאמה שלו מתבצעת לבד (אפשר לבטל בלחיצה). מה שלא הותאם מגיע לבדיקה ו/או בהתראה, לפי ההגדרה. מספר של הורה או איש צוות לא נוסף לעולם. כל שינוי נרשם ביומן.'),
      !data.feature ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('info', { size: 18 }), 'היכולת כבויה ביכולות המערכת (ניהול ← יכולות): אין בדיקה ואין שינוי בכרטיסים.') : null,
      !data.evant ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), 'אין חיבור לאיבנט: אין ממה לקרוא את חברי הקבוצות.') : null,
      data.evantError ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), `רשימת הקבוצות לא התקבלה מאיבנט: ${data.evantError}`) : null,
      sub('מעקב',
        switchRow('פעיל', 'לבדוק את הקבוצות שבמעקב ולהוסיף מספרים לכרטיסים', S().enabled, v => save({ enabled: v })),
        el('div', { class: 'field' }, el('span', { class: 'bt-sr-label' }, 'הקבוצות באיבנט שבמעקב'), chips, adderBox,
          el('p', { class: 'field-hint' }, 'הקבוצות שאליהן נרשמים בעצמם (למשל קבוצת ההרשמה של השנה). ריק עד שבוחרים.')),
        el('div', { class: 'bt-sr-nums' },
          field('כל כמה דקות לבדוק', every, { hint: 'בין 5 ל־1440. הבדיקה קוראת את חברי הקבוצות מאיבנט.' }),
          field('כמה חדשים בכל בדיקה', perPoll, { hint: 'השאר בבדיקה הבאה (מונע עומס כשמצטרפים רבים).' })),
        choice('מי שכבר בקבוצה כשהיא נוספת', SELFREG_EXISTING, S().existing, k => save({ existing: k })),
        switchRow('גם מיד בהצטרפות (webhook)', 'באיבנט: Settings ← Webhooks ← Join Organization Webhook, אותה כתובת של ההודעות הנכנסות (ניהול ← חיבורים). המערכת בודקת מול איבנט שהמספר באמת בקבוצה שבמעקב.', S().webhook, v => save({ webhook: v })),
        el('div', { class: 'bt-sr-check' }, checkNow, lastLine)),
      sub('זיהוי השם',
        choice('כמה ודאי צריך להיות כדי להוסיף בלי בדיקה', SELFREG_CONFIDENCE, S().confidence, k => save({ confidence: k })),
        field('מילים שאינן חלק מהשם', savedText(S().ignore, v => save({ ignore: v }), { rows: 2, maxlength: 2000, label: 'מילים שאינן חלק מהשם', placeholder: SELFREG_IGNORE }),
          { hint: 'מופרדות בפסיק. ישיבות המוצא, קבוצות הרישום והשנה (פ"ז, תשפ"ו) מזוהות לבד.' }),
        field('כינויים לישיבות ולקבוצות', savedText(S().aliases, v => save({ aliases: v }), { rows: 3, maxlength: 4000, label: 'כינויים לישיבות ולקבוצות', placeholder: 'כפ"ח = כפר חב"ד' }),
          { hint: 'שורה לכל כינוי: הכינוי, סימן =, ושם הישיבה או הקבוצה כמו במערכת.' }),
        switchRow('כשהקוד לא מצא תלמיד אחד: לשאול את ה־AI', 'רק עם רשימה קצרה של מועמדים לפי השם והמקום (לא כל הישיבה, ובלי מספרי טלפון). התאמה בוודאות שמעל הסף מתבצעת לבד', S().ai, v => save({ ai: v })),
        !data.aiReady ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('info', { size: 18 }), data.aiDemo ? 'בהדגמה אין מודל אמיתי: מספר שהקוד לא התאים עובר לבדיקה.' : 'עוזר ה־AI לא מחובר: מספר שהקוד לא התאים עובר לבדיקה.') : null,
        el('div', { class: 'bt-sr-nums' },
          field('ודאות מינימלית (אחוזים)', aiMin, { hint: 'מתחת לזה: לבדיקה ו/או התראה.' }),
          field('כמה מועמדים ה־AI רואה', aiList, { hint: 'בין 2 ל־20.' })),
        field('המודל', aiModel),
        el('div', { class: 'field bt-sr-prompt' }, el('span', { class: 'bt-sr-label' }, 'ההנחיות ל־AI'), promptBox,
          el('p', { class: 'field-hint' }, 'מה ה־AI צריך לדעת כדי לבחור. המערכת מוסיפה לבד רק את רשימת המועמדים ואת צורת התשובה, ובודקת שהמזהה שנבחר ברשימה.'), promptReset)),
      sub('הכרטיס',
        choice('כשבכרטיס כבר יש מספר אחר', SELFREG_HAS_PHONE, S().hasPhone, k => save({ hasPhone: k })),
        choice('כשגם הטלפון הנוסף תפוס', SELFREG_ALT_TAKEN, S().altTaken, k => save({ altTaken: k })),
        switchRow('מספר שכבר בכרטיס של תלמיד אחר: מותר', 'שני תלמידים על אותו מספר (חברים בלי טלפון משלהם). הכרטיס של התלמיד השני לא משתנה, וביומן כתוב שהמספר משותף. כבוי: לבדיקה', S().shared, v => save({ shared: v })),
        switchRow('גם לצרף לקבוצות באיבנט', 'איש הקשר שנרשם מצורף לקבוצות שלו לפי המיפוי של "טלפונים של תלמידים ואיבנט" (ישיבת מוצא, קבוצת רישום, קבוצה וישיבה)', S().mapping, v => save({ mapping: v }))),
      sub('מספר שלא הותאם',
        choice('לאן הוא מגיע', SELFREG_NO_MATCH, S().noMatch, async k => { const ok = await save({ noMatch: k }); if (ok) alertBox.hidden = k === 'review'; return ok; }),
        (alertBox.append(...[
          el('span', { class: 'bt-sr-label' }, 'ההתראה: התראה אחת לכל בדיקה (ולא לכל מספר)'),
          el('div', { class: 'bt-ph-users-list bt-sr-channels', role: 'group', 'aria-label': 'דרך ההתראה' }, channelBoxes),
          managers.length ? el('div', { class: 'bt-ph-users' },
            el('p', { class: 'field-hint' }, 'למי: מי שמנהל את ההגדרות. בלי סימון: לכולם.'),
            el('div', { class: 'bt-ph-users-bar' }, button('בחירת כולם', () => setAll(true), { size: 'sm', variant: 'quiet' }), button('ניקוי', () => setAll(false), { size: 'sm', variant: 'quiet' })),
            el('div', { class: 'bt-ph-users-list' }, boxes.map(({ u, b }) => el('label', { class: 'check bt-ph-user' }, b, el('span', {}, u.name))))) : null].filter(Boolean)), alertBox)),
      el('div', { class: 'bt-ph-sub' }, reviewTitle, reviewBox),
      sub('עדכונים אוטומטיים אחרונים', el('p', { class: 'field-hint' }, 'מה נוסף לכרטיסים בלי אדם (לפי השם או של AI). "לבטל" מחזיר את הכרטיס למה שהיה, והמספר חוזר לבדיקה.'), recentBox,
        el('details', { class: 'bt-ph-more' }, manualTitle, manualBox)),
      texts));
  if (wanted) setTimeout(() => node.scrollIntoView({ block: 'start' }), 60);
  return node;
}
