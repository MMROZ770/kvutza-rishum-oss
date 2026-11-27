// עוזר ה־AI: חלונית צד שנפתחת מכל מסך. התשובה מוזרמת תוך כדי כתיבה.
// העוזר קורא נתונים לפי ההרשאות של המשתמש, ומנסח או מסכם. הוא לא מבצע פעולות במערכת.
//
// השיחה רצה בשרת. סגירת החלונית, מעבר למסך אחר או רענון הדף לא עוצרים אותה: כשחוזרים, החלונית מתחברת
// שוב לאותה שיחה ומציגה את מה שנכתב בינתיים. רק הכפתור "עצירה" עוצר.
import { el, api, icon, toast, richText, hebrewDateTime, loadPref, savePref, button, textarea, input, invalidateData } from './ui.mjs';
import { setParams, where, go } from './nav.mjs';
import { ctx } from './ctx.mjs';

const SUGGESTIONS = {
  dashboard: ['מה דורש טיפול היום?', 'מי נוכח הכי מעט בשבוע האחרון?', 'מי לא נכח היום באף סדר?'],
  students: ['מי נוכח הכי מעט מתחילת השנה?', 'אילו תלמידים ירדו בנוכחות בשבועיים האחרונים?'],
  student: ['תן לי סיכום מלא על התלמיד', 'מה הדפוס בנוכחות שלו?', 'נסח הודעה להורים על הנוכחות'],
  attendance: ['מי נוכח הכי מעט בחסידות בוקר החודש?', 'באילו סדרים הנוכחות הכללית הכי חלשה?'],
  mail: ['סכם את הדואר שלא נקרא', 'אילו הודעות מחכות לתשובה?'],
  smart: ['מי דורש בירור לגבי מכשיר חכם?', 'מי מחכה לאישור הורים?'],
  sms: ['נסח תזכורת קצרה על שעת תחילת הסדר'],
};
const MODES = [['auto', 'רגיל', 'לפי ההגדרות של המערכת'], ['fast', 'מהיר', 'מודל מהיר וזול יותר. מתאים לשאלות פשוטות'], ['deep', 'מעמיק', 'המודל החזק ביותר. מתאים לסיכומים ולשאלות מורכבות']];
const MODEL_NAME = { 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' };

const S = { panel: null, convId: null, context: null, status: null, mode: 'auto', live: new Map(), restored: false, lastCost: {} };
const money = v => `$${v < 0.095 ? v.toFixed(2) : v.toFixed(1)}`;
/** הערכת העלות של השאלה הבאה: ממוצע השאלות האחרונות במצב שנבחר, ובשיחה שכבר רצה גם לפי התשובה הקודמת שלה. */
function estimateText() {
  const base = S.status?.estimate?.[S.mode];
  if (base == null) return '';
  const last = S.lastCost[S.mode];
  return `השאלה הבאה: כ־${money(Math.max(0.01, last != null ? (base + last) / 2 : base))}`;
}
const refreshEstimate = () => { const n = S.panel?.querySelector('.ai-estimate'); if (n) n.textContent = estimateText(); };
const storeKey = () => `ai:conv:${ctx.me?.id ?? ''}`;
const remember = id => { S.convId = id; try { if (id) localStorage.setItem(storeKey(), id); else localStorage.removeItem(storeKey()); } catch { /* מצב פרטי */ } };
const busy = () => !!S.live.get(S.convId ?? 'new');
const isOpen = () => !!S.panel && !S.panel.hidden;

export async function openAssistant({ prompt = '', context = null, autoSend = false, conversationId = null } = {}) {
  S.status ??= await api('GET', '/api/ai/status').catch(() => null);
  if (!S.panel) build();
  S.panel.hidden = false;
  document.body.classList.add('assistant-open');
  document.querySelector('.btn-ai')?.classList.remove('has-news');
  setParams({ ai: 1, aiq: null, aiconv: null });
  // פעולה ממסך מסוים (עם הקשר) פותחת שיחה חדשה, כדי שההקשר הקודם לא יתערבב. שיחה קודמת שעדיין רצה ממשיכה ברקע.
  if (conversationId) await loadConversation(conversationId);          // "המשך השיחה" ממסך ההיסטוריה
  else if (context && (autoSend || prompt)) newConversation();
  else if (!S.restored) await restore();
  S.restored = true;
  if (context) S.context = context;
  const box = S.panel.querySelector('textarea');
  if (prompt) { box.value = prompt; box.dispatchEvent(new Event('input')); }
  // מה שנכתב בזמן שהחלונית הייתה סגורה: גוללים לסוף, כדי שהתשובה האחרונה תיראה מיד
  if (!prompt && !autoSend) { const log = logEl(); requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; }); }
  if (!S.status?.configured) showNotice('עוזר ה־AI עדיין לא חובר. צריך להגדיר מפתח API בשרת (ניהול והגדרות ← חיבורים).');
  else if (S.status.enabled === false) showNotice('עוזר ה־AI כבוי כרגע בהגדרות.');
  else if (autoSend && prompt) return send();
  box.focus();
}

/** סגירה רק מסתירה את החלונית. שיחה שרצה ממשיכה, והתשובה מחכה כשפותחים שוב. */
function close() {
  if (!S.panel) return;
  S.panel.hidden = true;
  document.body.classList.remove('assistant-open');
  setParams({ ai: null, aiq: null });
}

function showNotice(text) {
  const log = logEl();
  log.querySelector('.ai-notice')?.remove();
  log.prepend(el('p', { class: 'notice ai-notice' }, icon('info'), text));
}
const logEl = () => S.panel.querySelector('.ai-log');

function newConversation() {
  S.lastCost = {};
  remember(null); S.context = null;
  logEl().replaceChildren(welcome());
  syncButtons();
}

function welcome() {
  const screen = where().segments[0] ?? 'dashboard';
  const ideas = SUGGESTIONS[screen] ?? SUGGESTIONS.dashboard;
  return el('div', { class: 'ai-welcome' },
    el('p', {}, S.status?.demo ? 'מצב הדגמה: התשובות כאן מדומות, בלי מודל אמיתי.' : 'אפשר לשאול על תלמידים, נוכחות, אישורים, מסמכים, התכתבות ומכשירים, או לבקש ניסוח של הודעה.'),
    el('div', { class: 'ai-ideas' }, ideas.map(text => el('button', { type: 'button', class: 'chip', onclick: () => ask(text) }, text))));
}
function ask(text) { const box = S.panel.querySelector('textarea'); box.value = text; send(); }

function build() {
  S.mode = MODES.some(m => m[0] === loadPref('aiMode', 'auto')) ? loadPref('aiMode', 'auto') : 'auto';
  const log = el('div', { class: 'ai-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'השיחה עם העוזר' });
  const box = el('textarea', { class: 'input', rows: 2, placeholder: 'שאלה או בקשה…', 'aria-label': 'הודעה לעוזר', maxlength: 60000 });
  const sendBtn = el('button', { type: 'button', class: 'btn btn-primary ai-send', 'aria-label': 'שליחה' }, icon('send'));
  // צירוף קבצים: תמונות, PDF, טקסט ומסמכי Word. אפשר גם להדביק תמונה או לגרור קובץ אל החלונית.
  const filePick = el('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,.pdf,.txt,.csv,.md,.docx' });
  const fileBtn = el('button', { type: 'button', class: 'btn btn-secondary ai-attach', 'aria-label': 'צירוף קובץ או תמונה', title: 'צירוף קובץ או תמונה (אפשר גם להדביק או לגרור)' }, icon('paperclip'));
  const fileChips = el('div', { class: 'ai-files', hidden: true, 'aria-label': 'קבצים מצורפים' });
  S.files = [];
  S.drawFiles = () => {
    fileChips.hidden = !S.files.length;
    fileChips.replaceChildren(...S.files.map((f, i) => el('span', { class: 'pill' }, icon(f.type.startsWith('image/') ? 'image' : 'file', { size: 14 }), f.name,
      el('button', { type: 'button', class: 'pill-x', 'aria-label': `הסרת ${f.name}`, onclick: () => { S.files.splice(i, 1); S.drawFiles(); } }, icon('x', { size: 14 })))));
  };
  const addFiles = list => {
    for (const f of list) {
      if (S.files.length >= 6) { toast('אפשר לצרף עד 6 קבצים לשאלה אחת', { kind: 'error' }); break; }
      if (!/^image\/|pdf$|^text\/|wordprocessingml/.test(f.type) && !/\.(md|csv|txt|docx|pdf)$/i.test(f.name)) { toast(`סוג הקובץ של "${f.name}" לא נתמך`, { kind: 'error' }); continue; }
      S.files.push(f);
    }
    S.drawFiles();
  };
  fileBtn.addEventListener('click', () => filePick.click());
  filePick.addEventListener('change', () => { addFiles([...filePick.files]); filePick.value = ''; });
  const stopBtn = el('button', { type: 'button', class: 'btn btn-secondary ai-stop', hidden: true }, icon('stop', { size: 16 }), el('span', { class: 'btn-label' }, 'עצירה'));
  fileBtn.hidden = !ctx.feature('ai_files');
  sendBtn.addEventListener('click', () => send());
  stopBtn.addEventListener('click', () => { if (S.convId) api('POST', '/api/ai/stop', { conversationId: S.convId }).catch(() => {}); });
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  box.addEventListener('input', () => { box.style.height = 'auto'; box.style.height = `${Math.min(220, box.scrollHeight)}px`; });
  box.addEventListener('paste', e => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
  const modeSeg = el('div', { class: 'segmented ai-mode', role: 'group', 'aria-label': 'מצב העוזר' }, MODES.map(([key, label, hint]) =>
    el('button', { type: 'button', title: hint, 'aria-pressed': String(S.mode === key), onclick: e => {
      S.mode = key; savePref('aiMode', key);
      for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      refreshEstimate();
    } }, label)));
  // העלות המשוערת של השאלה הבאה מוצגת לכל משתמש. הסיכום מתחילת החודש נמצא ב"החשבון שלי" (לחיצה על השם בתפריט).
  const month = el('span', { class: 'ai-month ai-estimate', title: 'הערכה לפי העלות הממוצעת של השאלות האחרונות במצב הזה. שאלה שדורשת קריאת מסמכים רבים עולה יותר. הסיכום מתחילת החודש: ב"החשבון שלי".' }, estimateText());
  S.panel = el('aside', { class: 'assistant', role: 'complementary', 'aria-label': 'עוזר AI', hidden: true },
    el('header', { class: 'assistant-head' }, icon('sparkles'), el('h2', {}, 'עוזר AI'),
      el('div', { class: 'assistant-actions' },
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'שיחות קודמות', title: 'שיחות קודמות', onclick: showHistory }, icon('history')),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'שיחה חדשה', title: 'שיחה חדשה', onclick: () => { newConversation(); box.focus(); } }, icon('plus')),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'סגירת העוזר (השיחה ממשיכה ברקע)', title: 'סגירה. שיחה שרצה ממשיכה ברקע', onclick: close }, icon('x')))),
    log,
    el('footer', { class: 'assistant-foot' }, fileChips, el('div', { class: 'ai-input' }, box, fileBtn, filePick, sendBtn, stopBtn),
      el('div', { class: 'ai-foot-row' }, modeSeg, month),
      el('p', { class: 'ai-disclaimer' }, 'העוזר עלול לטעות. לפני החלטה, כדאי לבדוק מול הנתונים עצמם.')));
  S.panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  document.body.append(S.panel);
  log.replaceChildren(welcome());
}

function syncButtons() {
  if (!S.panel) return;
  const on = busy();
  S.panel.querySelector('.ai-send').hidden = on;
  S.panel.querySelector('.ai-stop').hidden = !on;
}

/** בפתיחה הראשונה אחרי טעינת הדף: חוזרים לשיחה האחרונה, ואם היא עדיין רצה מתחברים אליה */
async function restore() {
  let id = null;
  try { id = localStorage.getItem(storeKey()); } catch { /* מצב פרטי */ }
  if (id) await loadConversation(id, { quiet: true });
}

async function showHistory() {
  const log = logEl();
  try {
    const { conversations } = await api('GET', '/api/ai/conversations');
    // כל השיחות (חיפוש, קריאה, ולמנהל גם של כולם): מסך ההיסטוריה המלא
    const full = ctx.feature('ai_history') ? el('a', { class: 'btn btn-quiet btn-sm', href: '/ai-history', onclick: e => { e.preventDefault(); go('/ai-history'); } }, icon('history', { size: 16 }), 'כל השיחות') : null;
    log.replaceChildren(el('div', { class: 'ai-history-head' }, el('h3', { class: 'mini-title' }, 'שיחות קודמות'), full), conversations.length ? el('ul', { class: 'ai-history' }, conversations.map(c => el('li', {},
      el('button', { type: 'button', class: 'link-btn', onclick: () => loadConversation(c.id) }, c.title ?? 'שיחה'),
      c.running ? el('span', { class: 'tag' }, 'עונה עכשיו…') : el('span', { class: 'muted' }, hebrewDateTime(c.updatedAt)),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'מחיקת השיחה', onclick: async e => {
        const row = e.currentTarget.closest('li');
        await api('POST', '/api/ai/conversation/delete', { id: c.id }).catch(() => {});
        if (S.convId === c.id) remember(null);
        row.remove();
      } }, icon('trash', { size: 16 }))))) : el('p', { class: 'muted' }, 'אין עדיין שיחות שמורות.'));
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

async function loadConversation(id, { quiet = false } = {}) {
  try {
    const conv = await api('GET', `/api/ai/conversation?id=${encodeURIComponent(id)}`);
    remember(conv.id); S.context = null;
    const log = logEl();
    rememberActions(conv.actions);
    log.replaceChildren(...conv.messages.map(m => bubble(m.role, m.text)));
    if (conv.running) follow(conv.id, { attach: true });
    else if (conv.messages.at(-1)?.role === 'user') log.append(el('p', { class: 'notice' }, icon('info'), 'לשאלה האחרונה לא נשמרה תשובה (ייתכן שהשרת הופעל מחדש באמצע). אפשר לשלוח אותה שוב.'));
    log.scrollTop = log.scrollHeight;
    syncButtons();
  } catch (err) {
    remember(null);
    if (!quiet) toast(err.message, { kind: 'error' });
  }
}

// ===== הודעות =====
/** מפריד את שורת "המשך: א | ב | ג" (שאלות המשך שהעוזר מציע) מגוף התשובה */
function splitFollowups(text) {
  const m = /\n?\s*המשך:\s*([^\n]+)\s*$/.exec(text);
  if (!m) return { body: text, followups: [] };
  return { body: text.slice(0, m.index).trimEnd(), followups: m[1].split('|').map(x => x.trim().replace(/^["״]|["״]$/g, '')).filter(x => x.length > 2).slice(0, 3) };
}

// ===== כרטיסי אישור =====
// כשהעוזר מציע פעולה (שליחת הודעה, אישור, תיקון רישום, הערה) מופיע בתוך התשובה כרטיס בולט עם הפרטים המדויקים.
// שום דבר לא מתבצע עד שלוחצים "מאשר". את הנוסח אפשר לתקן בכרטיס עצמו לפני האישור.
const ACTIONS = new Map();          // מזהה -> פרטי הפעולה
const CARDS = new Map();            // מזהה -> הרכיב שעל המסך (נשמר בין ציורים חוזרים, כדי שעריכה בכרטיס לא תאבד)
const ACTION_MARK = /\[\[action:(\d+)\]\]/g;
function rememberActions(list) { for (const a of list ?? []) { ACTIONS.set(a.id, { ...ACTIONS.get(a.id), ...a }); CARDS.delete(a.id); } }

function actionCard(id) {
  const a = ACTIONS.get(id);
  if (!a) return el('p', { class: 'muted' }, 'פעולה שהוצעה (הפרטים לא זמינים).');
  if (CARDS.has(id)) return CARDS.get(id);
  const card = el('div', { class: `ai-action ${a.status}`, role: 'group', 'aria-label': `אישור פעולה: ${a.title ?? ''}` });
  const draw = () => {
    const pending = a.status === 'pending';
    card.className = `ai-action ${a.status}`;
    const text = a.editable && pending ? textarea({ rows: Math.min(10, Math.max(3, Math.ceil(String(a.text ?? '').length / 42))), value: a.text ?? '', 'aria-label': 'נוסח', dir: 'auto' }) : null;
    const subject = a.subject != null && pending ? input({ value: a.subject, 'aria-label': 'נושא', maxlength: 500 }) : null;
    const decide = async approve => {
      try {
        const r = await api('POST', '/api/ai/action', { id, approve, ...(approve && text ? { text: text.value } : {}), ...(approve && subject ? { subject: subject.value } : {}) });
        if (approve && text) a.text = text.value;
        if (approve && subject) a.subject = subject.value;
        a.status = r.status; a.result = r.result ?? null;
        if (approve) invalidateData();
        draw();
      } catch (err) {
        if (err.status === 409 || err.status === 410) { a.status = 'declined'; a.result = err.message; draw(); }
        else if (err.status >= 500 || err.status === 0) { a.status = 'failed'; a.result = err.message; draw(); }
        toast(err.message, { kind: 'error', duration: 9000 });
      }
    };
    card.replaceChildren(
      el('div', { class: 'ai-action-head' }, icon(a.icon ?? 'send', { size: 18 }), el('strong', {}, pending ? `לאשר: ${a.title}?` : a.title)),
      el('dl', { class: 'ai-action-facts' }, a.to ? [el('dt', {}, 'אל'), el('dd', {}, a.to)] : null, (a.fields ?? []).map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]),
        subject ? [el('dt', {}, 'נושא'), el('dd', {}, subject)] : a.subject ? [el('dt', {}, 'נושא'), el('dd', {}, a.subject)] : null),
      // (replaceChildren writes a null as the text "null": a card without text gets an empty string here)
      text ? el('div', { class: 'ai-action-text' }, text, el('small', { class: 'muted' }, 'זה הנוסח שיישלח. אפשר לתקן אותו כאן לפני האישור.')) : a.text ? el('blockquote', { class: 'ai-action-quote', dir: 'auto' }, a.text) : '',
      pending ? el('div', { class: 'ai-action-foot' }, button(a.confirm ?? 'מאשר', () => decide(true), { variant: 'primary', iconName: 'check', busyLabel: 'מבצע…' }), button('לא מאשר', () => decide(false), { variant: 'secondary', iconName: 'x' }))
        : el('p', { class: `ai-action-result ${a.status}` }, icon(a.status === 'done' ? 'checkCircle' : a.status === 'failed' ? 'alert' : 'x', { size: 16 }),
          a.status === 'done' ? (a.result ?? 'בוצע') : a.status === 'failed' ? `לא בוצע: ${a.result ?? 'תקלה'}` : (a.result && a.result !== 'פג תוקף' ? a.result : 'לא אושר. הפעולה לא בוצעה.')));
  };
  draw();
  CARDS.set(id, card);
  return card;
}

function renderAnswer(node, text, { final = false, meta = null } = {}) {
  const ids = [...text.matchAll(ACTION_MARK)].map(m => Number(m[1]));
  const { body, followups } = splitFollowups(text.replace(ACTION_MARK, '').replace(/\n{3,}/g, '\n\n'));
  const content = richText(body);
  // טיוטות (בלוק ציטוט) מקבלות כפתור העתקה משלהן
  if (final) for (const q of content.querySelectorAll('blockquote')) q.append(copyButton(() => q.dataset.text ?? q.innerText, 'העתקת הטיוטה'));
  const parts = [content, ...ids.map(actionCard)];
  if (final) {
    if (body.trim()) parts.push(el('div', { class: 'ai-answer-foot' }, copyButton(() => body, 'העתקה'),
      meta ? el('span', { class: 'ai-meta' }, [meta.seconds != null ? `${meta.seconds} שנ׳` : null, MODEL_NAME[meta.model] ?? null, meta.cost != null ? `כ־$${meta.cost < 0.01 ? meta.cost.toFixed(3) : meta.cost.toFixed(2)}` : null].filter(Boolean).join(' · ')) : null));
    if (followups.length) parts.push(el('div', { class: 'ai-ideas ai-followups' }, followups.map(f => el('button', { type: 'button', class: 'chip', onclick: () => ask(f) }, f))));
  }
  node.replaceChildren(...parts);
}

function bubble(role, text) {
  if (role === 'user') return el('div', { class: 'ai-msg ai-user' }, el('p', {}, text));
  const node = el('div', { class: 'ai-msg ai-bot' });
  const inner = el('div', {});
  renderAnswer(inner, text, { final: true });
  node.append(inner);
  return node;
}
const copyButton = (getText, label) => el('button', { type: 'button', class: 'btn btn-quiet btn-sm ai-copy', onclick: async () => {
  try { await navigator.clipboard.writeText(getText()); toast('הועתק', { duration: 1500 }); } catch { toast('לא הצלחנו להעתיק', { kind: 'error' }); }
} }, icon('copy', { size: 14 }), label);

// ===== שליחה ומעקב אחרי התשובה =====
async function send() {
  if (busy()) return;
  const box = S.panel.querySelector('textarea');
  const files = S.files ?? [];
  const question = box.value.trim() || (files.length ? 'מה יש בקבצים שצירפתי?' : '');
  if (!question) return;
  let attachments = [];
  try { attachments = await Promise.all(files.map(async f => ({ name: f.name, dataUrl: await prepareFile(f) }))); }
  catch (err) { toast(err.message, { kind: 'error' }); return; }
  S.files = []; S.drawFiles?.();
  const log = logEl();
  log.querySelector('.ai-welcome')?.remove(); log.querySelector('.ai-notice')?.remove();
  log.querySelectorAll('.ai-followups').forEach(n => n.remove());
  box.value = ''; box.style.height = 'auto';
  log.append(bubble('user', attachments.length ? `${question}\n\n(צורפו: ${attachments.map(a => a.name).join(', ')})` : question));
  log.scrollTop = log.scrollHeight;
  const body = { message: question, attachments: attachments.length ? attachments : undefined, conversationId: S.convId, mode: S.mode === 'auto' ? undefined : S.mode, context: S.context ?? ctx.aiContext ?? { screen: document.title.split(' · ')[0] } };
  await follow(S.convId ?? 'new', { body });
}

/**
 * מציג תשובה שנכתבת עכשיו. body = שאלה חדשה (POST); attach = התחברות לשיחה שכבר רצה בשרת (GET).
 * אם החיבור נופל באמצע, מתחברים מחדש לאותה ריצה. היא ממשיכה בשרת בכל מקרה.
 */
async function follow(key, { body = null, attach = false } = {}) {
  const log = logEl();
  const steps = el('ul', { class: 'ai-steps', 'aria-live': 'polite' });
  const content = el('div', {});
  const working = el('p', { class: 'ai-working' }, el('span', { class: 'ai-dots', 'aria-hidden': 'true' }), el('span', {}, 'חושב…'));
  const answer = el('div', { class: 'ai-msg ai-bot' }, steps, content, working);
  log.append(answer);
  log.scrollTop = log.scrollHeight;
  const state = { key, text: '', steps: new Map(), meta: null, error: null };
  S.live.set(key, state);
  syncButtons();

  let pendingDraw = false;
  let finalized = false;                 // אחרי הציור הסופי, ציור ביניים שעוד ממתין לא ידרוס אותו
  const redraw = () => {
    if (pendingDraw || finalized) return;
    pendingDraw = true;
    requestAnimationFrame(() => {
      pendingDraw = false;
      if (finalized) return;
      const near = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
      renderAnswer(content, state.text);
      if (near && answer.isConnected) log.scrollTop = log.scrollHeight;
    });
  };
  const addStep = step => {
    if (state.steps.has(step.id)) return;
    const li = el('li', { class: step.done ? 'done' : '' }, el('span', { class: 'ai-step-mark', 'aria-hidden': 'true' }), step.label ?? 'בודק נתונים');
    state.steps.set(step.id, li); steps.append(li);
  };
  const onEvent = event => {
    if (event.type === 'start') {
      if (event.conversationId && key !== event.conversationId) { S.live.delete(key); key = state.key = event.conversationId; S.live.set(key, state); if (answer.isConnected) remember(key); }
      state.text = event.text ?? ''; for (const st of event.steps ?? []) addStep(st);
      if (state.text) { working.hidden = true; redraw(); }
      syncButtons();
    } else if (event.type === 'text') { state.text += event.delta; working.hidden = true; redraw(); }
    else if (event.type === 'tool') { addStep(event); working.hidden = false; working.lastChild.textContent = `${event.label ?? 'בודק נתונים'}…`; if (answer.isConnected) log.scrollTop = log.scrollHeight; }
    else if (event.type === 'tool_done') { state.steps.get(event.id)?.classList.add('done'); working.lastChild.textContent = 'חושב…'; }
    else if (event.type === 'action') { if (!ACTIONS.has(event.action.id)) ACTIONS.set(event.action.id, event.action); }
    else if (event.type === 'error') state.error = event.message;
    else if (event.type === 'done') state.meta = event;
  };

  /** קורא זרם אירועים עד סופו. מחזיר true אם הגיע אירוע הסיום. */
  const read = async res => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
        const line = frame.split('\n').find(l => l.startsWith('data: '));
        if (!line) continue;
        try { onEvent(JSON.parse(line.slice(6))); } catch { /* מסגרת פגומה */ }
      }
    }
    return !!state.meta;
  };

  let fatal = null;
  try {
    let finished = false;
    if (!attach) {
      const res = await fetch('/api/ai/chat', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok || !res.body) { const err = await res.json().catch(() => ({})); throw new Error(err.error ?? 'העוזר לא זמין כרגע'); }
      finished = await read(res).catch(() => false);
    }
    // החיבור נסגר לפני הסיום (רשת חלשה, מעבר בין רשתות): מתחברים שוב לאותה ריצה
    for (let attempt = 0; !finished && attempt < 8 && key !== 'new'; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, Math.min(8000, 800 * 2 ** attempt)));
      const res = await fetch(`/api/ai/stream?id=${encodeURIComponent(key)}`, { credentials: 'same-origin' }).catch(() => null);
      if (!res) continue;
      if (res.status === 404) {
        // הריצה כבר הסתיימה ונשמרה: קוראים את התשובה מהשיחה השמורה
        const conv = await api('GET', `/api/ai/conversation?id=${encodeURIComponent(key)}`).catch(() => null);
        const last = conv?.messages.at(-1);
        if (last?.role === 'assistant') { state.text = last.text; state.meta = { type: 'done' }; }
        finished = true; break;
      }
      if (!res.ok || !res.body) continue;
      finished = await read(res).catch(() => false);
    }
    if (!finished) fatal = navigator.onLine ? 'החיבור לעוזר נותק. התשובה ממשיכה להיכתב בשרת ותופיע ב"שיחות קודמות".' : 'אין חיבור לאינטרנט. התשובה ממשיכה להיכתב בשרת ותופיע כשהחיבור יחזור.';
  } catch (error) {
    fatal = navigator.onLine ? error.message : 'אין חיבור לאינטרנט.';
  } finally {
    finalized = true;
    working.remove();
    for (const li of state.steps.values()) li.classList.add('done');
    renderAnswer(content, state.text, { final: true, meta: state.meta });
    const problem = state.error ?? fatal;
    if (problem) answer.append(el('p', { class: 'notice', role: 'alert' }, icon('alert'), problem));
    else if (!state.text.trim()) answer.append(el('p', { class: 'muted' }, 'לא התקבלה תשובה.'));
    S.live.delete(key);
    syncButtons();
    if (state.meta?.cost != null && S.status) {
      S.lastCost[state.mode ?? S.mode] = state.meta.cost;
      if (S.status.mine) { S.status.mine.answers += 1; S.status.mine.cost += state.meta.cost; }
      if (S.status.month) { S.status.month.answers += 1; S.status.month.cost += state.meta.cost; }
      refreshEstimate();
    }
    // התשובה הסתיימה כשהחלונית סגורה או בשיחה אחרת: מודיעים בעדינות
    const elsewhere = !answer.isConnected;
    if ((!isOpen() || elsewhere) && state.text.trim()) {
      document.querySelector('.btn-ai')?.classList.add('has-news');
      // "הצגה": פותח את החלונית וגולל אל התשובה עצמה. (בזמן שהחלונית סגורה הגלילה לא זזה, ולכן קודם נראתה רק השאלה.)
      toast('התשובה של העוזר מוכנה.', { duration: 12_000, action: { label: 'הצגה', onClick: async () => {
        await openAssistant();
        if (answer.isConnected) requestAnimationFrame(() => answer.scrollIntoView({ block: 'start' }));
        else if (state.key && state.key !== 'new') await loadConversation(state.key);
      } } });
    } else if (isOpen()) S.panel.querySelector('textarea').focus();
  }
}

/** קובץ לצירוף, כ־data URL. תמונה גדולה מוקטנת קודם (עד 2000 פיקסלים בצד הארוך), כדי שתעבור מהר ותעלה פחות. */
async function prepareFile(file) {
  const read = blob => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error(`לא הצלחנו לקרוא את "${file.name}"`)); r.readAsDataURL(blob); });
  const byName = { md: 'text/markdown', csv: 'text/csv', txt: 'text/plain', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[file.name.split('.').pop().toLowerCase()];
  if (!file.type.startsWith('image/')) {
    if (file.size > 14_000_000) throw new Error(`הקובץ "${file.name}" גדול מדי (עד 14MB)`);
    const url = await read(file);
    return byName ? url.replace(/^data:[^;]*;/, `data:${byName};`) : url;
  }
  if (file.size < 1_500_000 && /jpeg|png|webp|gif/.test(file.type)) return read(file);
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(`לא הצלחנו לקרוא את התמונה "${file.name}"`);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}
