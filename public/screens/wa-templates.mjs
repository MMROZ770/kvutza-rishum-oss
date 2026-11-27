// תבניות וואטסאפ: רשימה עם המצב של כל תבנית אצל Meta, כתיבת תבנית חדשה (עם עזרה מה־AI), ושליחה לאישור.
// תבנית מאושרת היא הדרך היחידה לפנות למי שלא כתב אלינו ב־24 השעות האחרונות.
import { el, api, icon, button, field, input, select, textarea, toast, dialog, confirmDialog, emptyState, skeleton } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { SUGGESTED_TEMPLATES } from './wa-suggested.mjs';

const CATEGORY = [['UTILITY', 'עדכון או שירות (ברירת מחדל)'], ['MARKETING', 'שיווק, הזמנה או פנייה כללית'], ['AUTHENTICATION', 'קוד אימות']];
const PILL = { APPROVED: 'pill-present', PENDING: 'pill-late', REJECTED: 'pill-absent', draft: 'pill-none', PAUSED: 'pill-absent', DISABLED: 'pill-absent' };
const count = body => { const found = [...String(body).matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m => Number(m[1])); return found.length ? Math.max(...found) : 0; };
const fill = (body, values) => String(body).replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => values[Number(n) - 1] || `{{${n}}}`);
/** שם באנגלית מתוך כותרת בעברית: תעתיק פשוט, כדי שלא יהיה צריך להמציא שם */
const LATIN = { א: 'a', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'v', ז: 'z', ח: 'ch', ט: 't', י: 'y', כ: 'k', ך: 'k', ל: 'l', מ: 'm', ם: 'm', נ: 'n', ן: 'n', ס: 's', ע: 'a', פ: 'p', ף: 'f', צ: 'tz', ץ: 'tz', ק: 'k', ר: 'r', ש: 'sh', ת: 't' };
export const slug = title => [...String(title).trim().toLowerCase()].map(c => LATIN[c] ?? (/[a-z0-9]/.test(c) ? c : /\s|[-_]/.test(c) ? '_' : '')).join('').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 60);

/** אבחון קטן לאדמין: כמה תבניות Meta החזירה, מתי הבדיקה האחרונה הצליחה, וכל כמה זמן בודקים עכשיו */
function diagLine(dg) {
  if (!dg) return null;
  const at = dg.lastRefreshAt ? new Date(dg.lastRefreshAt).toLocaleString('he-IL', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric' }) : null;
  return el('p', { class: 'field-hint tpl-diag', style: { margin: 0 } }, icon('info', { size: 14 }),
    ` אבחון: ${dg.remoteCount == null ? 'עוד לא נקראו תבניות מ־Meta' : dg.remoteCount === 1 ? 'Meta החזירה תבנית אחת' : `Meta החזירה ${dg.remoteCount} תבניות`}${at ? ` · בדיקה אחרונה שהצליחה: ${at}` : ''}`,
    ` · ${dg.pending ? `${dg.pending} ממתינות לאישור, בודקים כל ${dg.checkEverySeconds} שניות` : `בודקים כל ${Math.round(dg.checkEverySeconds / 60)} דקות`}`,
    dg.lastError ? el('span', { class: 'field-error' }, ` · שגיאה אחרונה: ${dg.lastError}`) : null);
}

export function openTemplates({ onChange } = {}) {
  const host = el('div', { style: { display: 'grid', gap: '14px' } }, skeleton(4));
  const d = dialog({ title: 'תבניות וואטסאפ', size: 'lg', body: host, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  let data = null;

  async function load() {
    try { data = await api('GET', '/api/wa/templates/manage'); } catch (err) { host.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את התבניות', err.message, button('נסה שוב', load, { variant: 'primary' }))); return; }
    draw();
    keepLive();
  }
  const refresh = async () => { await load(); onChange?.(); };
  // כל עוד החלונית פתוחה ויש תבנית שממתינה לאישור: המצב מתעדכן לבד כל 30 שניות (בלי לחכות ל"רענון")
  let live = null;
  const keepLive = () => {
    clearTimeout(live);
    const pending = (data?.templates ?? []).some(t => t.status === 'PENDING' || t.status === 'IN_APPEAL');
    if (pending && d.root?.isConnected !== false) live = setTimeout(async () => { if (!host.isConnected) return; await load(); }, 30_000);
  };

  function draw() {
    const row = t => el('article', { class: 'tpl-item' },
      el('header', { class: 'tpl-head' }, el('strong', { class: 'ltr', dir: 'ltr' }, t.name), el('span', { class: 'muted' }, `${t.language} · ${CATEGORY.find(c => c[0] === t.category)?.[1].split(' (')[0] ?? t.category}`),
        el('span', { class: `pill ${PILL[t.status] ?? 'pill-none'}` }, t.statusLabel)),
      el('p', { class: 'tpl-body', dir: 'auto' }, t.body),
      // נדחתה: הסיבה בעברית (והקוד של Meta בקטן), וכפתור "עריכה ושליחה מחדש"
      t.status === 'REJECTED' ? el('div', { class: 'tpl-reject', role: 'note' }, el('strong', {}, 'למה נדחתה: '), t.reasonText ?? t.reason ?? 'Meta לא פירטה סיבה.',
        t.reason && t.reasonText && t.reasonText !== t.reason ? el('span', { class: 'muted ltr', dir: 'ltr' }, ` (${t.reason})`) : null) : t.reason ? el('p', { class: 'field-error', style: { margin: 0 } }, t.reason) : null,
      !t.atMeta && !['draft', 'REJECTED'].includes(t.status) ? el('p', { class: 'muted', style: { margin: 0 } }, 'נשלחה לאישור. אם Meta לא קיבלה אותה, היא נשלחת שוב לבד אחרי 10 דקות.') : null,
      t.status === 'REJECTED' && t.atMeta ? el('div', { class: 'row-actions' }, button('עריכה ושליחה מחדש', () => edit(t, { asNew: true }), { size: 'sm', iconName: 'edit', variant: 'primary' }))
        : t.atMeta || !['draft', 'REJECTED'].includes(t.status) ? el('div', { class: 'row-actions' }, button('עריכה (תישלח כתבנית חדשה)', () => edit(t, { asNew: true }), { size: 'sm', iconName: 'edit', variant: 'quiet' })) : null,
      !t.atMeta && ['draft', 'REJECTED'].includes(t.status) ? el('div', { class: 'row-actions' },
        data.configured ? button('שליחה לאישור', async () => {
          if (!(await confirmDialog({ title: 'שליחה לאישור של Meta', message: `התבנית "${t.name}" תישלח לבדיקה. אחרי השליחה אי אפשר לערוך אותה; אם תידחה אפשר לתקן ולשלוח שוב. האישור לוקח בין כמה דקות ליום.`, confirmLabel: 'שליחה לאישור' }))) return;
          try { await api('POST', '/api/wa/templates/submit', { id: t.id }); toast('התבנית נשלחה לאישור'); refresh(); } catch (err) { toast(err.message, { kind: 'error', duration: 12_000 }); }
        }, { variant: 'primary', size: 'sm', iconName: 'send' }) : null,
        button(t.status === 'REJECTED' ? 'עריכה ושליחה מחדש' : 'עריכה', () => edit(t), { size: 'sm', iconName: 'edit', variant: t.status === 'REJECTED' ? 'primary' : 'secondary' }),
        button('מחיקה', async () => {
          if (!(await confirmDialog({ title: 'מחיקת טיוטה', message: `הטיוטה "${t.name}" תימחק.`, confirmLabel: 'מחיקה', danger: true }))) return;
          try { await api('POST', '/api/wa/templates/delete', { id: t.id }); refresh(); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { size: 'sm', variant: 'quiet' })) : null);
    const drafts = data.templates.filter(t => !t.atMeta && ['draft', 'REJECTED'].includes(t.status));
    const remote = data.templates.filter(t => t.atMeta || !['draft', 'REJECTED'].includes(t.status));
    // תבניות מוצעות (לפי ההודעות שהישיבה שולחת) שעוד לא נוספו
    const have = new Set(data.templates.map(t => t.name));
    const suggested = SUGGESTED_TEMPLATES.filter(t => !have.has(t.name));
    const addSuggested = async list => {
      let added = 0;
      for (const t of list) { try { await api('POST', '/api/wa/templates/save', { name: t.name, language: t.language, category: t.category, body: t.body, examples: t.examples }); added += 1; } catch { /* כבר קיימת */ } }
      toast(added === 1 ? 'התבנית נוספה לטיוטות' : `${added} תבניות נוספו לטיוטות`);
      refresh();
    };
    const suggestedBox = suggested.length ? el('details', { class: 'tpl-list', open: !data.templates.length },
      el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, `תבניות מוצעות (${suggested.length})`),
      el('p', { class: 'field-hint', style: { margin: '6px 0' } }, 'נוסחים מוכנים לפי ההודעות שהישיבה שולחת. מה שמוסיפים עובר לטיוטות, ושם אפשר לערוך לפני השליחה לאישור.'),
      el('div', { class: 'toolbar' }, button('הוספת כולן לטיוטות', () => addSuggested(suggested), { size: 'sm', iconName: 'plus' })),
      suggested.map(t => el('article', { class: 'tpl-item' }, el('header', { class: 'tpl-head' }, el('strong', {}, t.title), el('span', { class: 'muted ltr', dir: 'ltr' }, t.name),
        button('הוספה לטיוטות', () => addSuggested([t]), { size: 'sm' })), el('p', { class: 'tpl-body', dir: 'auto' }, t.body)))) : null;
    host.replaceChildren(...[
      el('p', { class: 'muted', style: { margin: 0 } }, 'לפי כללי וואטסאפ, למי שלא כתב אלינו ב־24 השעות האחרונות אפשר לשלוח רק תבנית שאושרה מראש. כותבים כאן את הנוסח, שולחים לאישור, ואחרי האישור התבנית זמינה בשליחה.'),
      !data.configured ? el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), 'וואטסאפ עדיין לא חובר, ולכן אפשר בינתיים רק להכין טיוטות. החיבור: ניהול ← חיבורים ← וואטסאפ.') : null,
      data.error ? el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), `לא הצלחנו לקרוא את התבניות מ־Meta: ${data.error}`) : null,
      diagLine(data.diagnostic),
      el('div', { class: 'toolbar' }, button('תבנית חדשה', () => edit(null), { variant: 'primary', iconName: 'plus' }), button('רענון המצב', refresh, { iconName: 'refresh', variant: 'quiet' })),
      drafts.length ? el('section', { class: 'tpl-list' }, el('h3', {}, `טיוטות (${drafts.length})`), drafts.map(row)) : null,
      suggestedBox,
      remote.length ? el('section', { class: 'tpl-list' }, el('h3', {}, `נשלחו לאישור (${remote.length})`), remote.map(row))
        : drafts.length || suggested.length ? null : emptyState('chat', 'עדיין אין תבניות', 'לחץ "תבנית חדשה" כדי לכתוב את הראשונה.')].filter(Boolean));
  }

  function edit(t, { asNew = false } = {}) {
    const title = input({ maxlength: 60, placeholder: 'למשל: אישור נסיעה', value: '' });
    const name = input({ maxlength: 60, dir: 'ltr', placeholder: 'ishur_nesia', value: t?.name ?? '' });
    const category = select(CATEGORY, { value: t?.category ?? 'UTILITY' });
    const language = select([['he', 'עברית'], ['en_US', 'אנגלית'], ['en', 'אנגלית (כללי)']], { value: t?.language ?? 'he' });
    const body = textarea({ rows: 6, maxlength: 1024, value: t?.body ?? '', placeholder: 'שלום {{1}}, ...' });
    const examplesHost = el('div', { class: 'form-grid' });
    const preview = el('p', { class: 'tpl-body tpl-preview', dir: 'auto' });
    const error = el('p', { class: 'field-error', role: 'alert' });
    let examples = [...(t?.examples ?? [])];
    let nameTouched = !!t;
    title.addEventListener('input', () => { if (!nameTouched) name.value = slug(title.value); });
    name.addEventListener('input', () => { nameTouched = true; });
    const sync = () => {
      const n = count(body.value);
      examples.length = n;
      examplesHost.replaceChildren(...Array.from({ length: n }, (_, i) => {
        const box = input({ maxlength: 200, value: examples[i] ?? '', placeholder: i === 0 ? 'למשל: ישראל ישראלי' : 'ערך לדוגמה', oninput: e => { examples[i] = e.target.value; preview.textContent = fill(body.value, examples); } });
        return field(`דוגמה למשתנה {{${i + 1}}}`, box);
      }));
      preview.textContent = fill(body.value, examples) || 'התצוגה המקדימה תופיע כאן.';
    };
    body.addEventListener('input', sync);
    sync();
    const addVar = () => {
      const next = `{{${count(body.value) + 1}}}`;
      const at = body.selectionStart ?? body.value.length;
      body.value = `${body.value.slice(0, at)}${next}${body.value.slice(body.selectionEnd ?? at)}`;
      body.focus(); body.setSelectionRange(at + next.length, at + next.length); sync();
    };
    const ai = ctx.can('ai.use') ? button('עזרה בניסוח מה־AI', async () => {
      const goal = body.value.trim() || title.value.trim();
      if (!goal) { error.textContent = 'כתוב קודם כמה מילים על מה שהתבנית צריכה לומר (בשדה הנוסח או בכותרת).'; return; }
      try {
        const r = await api('POST', '/api/ai/draft', { kind: 'wa-template', prompt: `נסח תבנית הודעת וואטסאפ עסקית בעברית עבור הנהלת ישיבה, לפי הכללים של Meta:
- פרטים שמשתנים מנמען לנמען (שם התלמיד, תאריך, שעה, סדר) נכתבים כמשתנים ממוספרים ברצף: {{1}}, {{2}} וכן הלאה.
- ההודעה לא מתחילה ולא מסתיימת במשתנה, ואין שני משתנים צמודים.
- עד 600 תווים, בלי אימוג'י, בלי קישורים, בלי הבטחות ובלי לשון שיווקית.
- הנוסח מנומס, ברור וקצר, ומסתיים ב"הנהלת הישיבה".
החזר רק את נוסח התבנית.

מה התבנית צריכה לומר: ${goal}` });
        if (r.text) { body.value = r.text.slice(0, 1024); sync(); toast('ה־AI הציע נוסח. בדוק אותו ומלא דוגמאות למשתנים.'); }
      } catch (err) { error.textContent = err.message; }
    }, { iconName: 'sparkles', size: 'sm', variant: 'quiet', busyLabel: 'מנסח…' }) : null;
    const form = el('div', { style: { display: 'grid', gap: '12px' } },
      t ? null : field('כותרת (לשימוש שלך, בעברית)', title, { hint: 'ממנה נגזר השם באנגלית' }),
      el('div', { class: 'form-grid' }, field('שם התבנית', name, { hint: 'אותיות קטנות באנגלית, ספרות וקו תחתון' }), field('סוג', category, { hint: 'הודעה על נוכחות, אישור או תזכורת היא "עדכון או שירות"' }), field('שפה', language)),
      field('נוסח ההודעה', body, { hint: 'משתנה נכתב כך: {{1}}. כל משתנה מוחלף בזמן השליחה בערך של הנמען.' }),
      el('div', { class: 'toolbar' }, button('הוספת משתנה', addVar, { size: 'sm', iconName: 'plus' }), ai),
      examplesHost,
      el('div', {}, el('span', { class: 'field-label' }, 'תצוגה מקדימה'), preview), error);
    if (asNew) form.prepend(el('p', { class: 'notice', style: { margin: 0 } }, icon('info'), 'התבנית הזו כבר נשלחה ל־Meta, ושם אי אפשר לשנות אותה. השינוי יישמר כתבנית חדשה (עם מספר גרסה בשם) ויישלח לאישור.'));
    const save = async draftOnly => {
      error.textContent = '';
      try {
        const r = await api('POST', '/api/wa/templates/save', { id: t?.id ?? undefined, name: name.value, language: language.value, category: category.value, body: body.value, examples, draftOnly });
        fd.close();
        toast(r.submitted ? `התבנית${r.renamed ? ` ${r.renamed}` : ''} נשמרה ונשלחה לאישור של Meta` : draftOnly ? 'הטיוטה נשמרה' : `התבנית נשמרה, אבל לא נשלחה לאישור: ${r.submitError ?? ''}`, { kind: r.submitted || draftOnly ? 'ok' : 'error', duration: 10_000 });
        refresh();
      } catch (err) { error.textContent = err.message; }
    };
    const fd = dialog({ title: asNew ? 'עריכה כתבנית חדשה' : t ? 'עריכת תבנית' : 'תבנית חדשה', size: 'lg', body: form, actions: [
      button('שמירה ושליחה לאישור', () => save(false), { variant: 'primary', iconName: 'send' }),
      button('שמירה כטיוטה בלבד', () => save(true), { variant: 'quiet' }), button('ביטול', () => fd.close(), { variant: 'quiet' })] });
  }

  load();
  return d;
}

/** אשף החיבור: שלושה ערכים מ־Meta, בדיקה, בחירת מספר, וחיבור */
export function openWaWizard({ onDone } = {}) {
  const appId = input({ dir: 'ltr', inputmode: 'numeric', autocomplete: 'off', placeholder: '1349…' });
  const appSecret = input({ type: 'password', dir: 'ltr', autocomplete: 'off' });
  const token = textarea({ rows: 3, dir: 'ltr', autocomplete: 'off', spellcheck: 'false', class: 'input secret-area' });
  const wabaId = input({ dir: 'ltr', inputmode: 'numeric', autocomplete: 'off', placeholder: 'לא חובה' });
  const pin = input({ dir: 'ltr', inputmode: 'numeric', maxlength: 6, autocomplete: 'off', placeholder: 'רק אם התבקשת' });
  const result = el('div', { 'aria-live': 'polite', style: { display: 'grid', gap: '10px' } });
  let chosen = null;
  const values = () => ({ appId: appId.value.trim(), appSecret: appSecret.value.trim(), token: token.value.trim(), wabaId: wabaId.value.trim() || undefined });
  const check = async () => {
    chosen = null;
    result.replaceChildren(skeleton(2));
    let r;
    try { r = await api('POST', '/api/wa/setup/check', values()); } catch (err) { result.replaceChildren(el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), err.message)); return; }
    const phones = r.accounts.flatMap(a => a.phones.map(p => ({ ...p, wabaId: a.id, account: a.name })));
    const notes = [
      r.permanent ? null : el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), 'זה מפתח זמני שיפוג בקרוב. לחיבור קבוע צריך מפתח של System User עם תוקף "Never".'),
      r.missing.length ? el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), `למפתח חסרות הרשאות: ${r.missing.join(', ')}. מנפיקים אותו מחדש עם שתי ההרשאות.`) : null,
      !phones.length ? el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), 'המפתח תקין, אבל לא נמצא חשבון וואטסאפ שהוא רשאי לגשת אליו. פתח למטה "רק אם צריך", הזן את מזהה החשבון (Messaging Account ID, מופיע אצל Meta ליד שם החשבון) ולחץ שוב "בדיקה".') : null];
    result.replaceChildren(...[...notes,
      phones.length ? el('fieldset', { class: 'form-section' }, el('legend', {}, 'באיזה מספר להשתמש'), phones.map(p => el('label', { class: 'check' },
        el('input', { type: 'radio', name: 'wa-phone', onchange: () => { chosen = p; } }), el('span', {}, el('strong', { class: 'ltr', dir: 'ltr' }, p.number), ` · ${p.name ?? ''}${p.test ? ' · מספר ניסיון של Meta' : ''}${p.account ? ` · ${p.account}` : ''}`)))) : null].filter(Boolean));
  };
  const save = async () => {
    if (!chosen) { toast('קודם לוחצים "בדיקה" ובוחרים מספר', { kind: 'error' }); return; }
    try {
      const r = await api('POST', '/api/wa/setup/save', { ...values(), wabaId: chosen.wabaId, phoneId: chosen.id, pin: pin.value.trim() || undefined });
      result.replaceChildren(el('ul', { class: 'wizard-steps' }, r.steps.map(s => el('li', { class: s.ok ? 'ok' : 'bad' }, icon(s.ok ? 'checkCircle' : 'alert', { size: 18 }), el('span', {}, s.label, s.ok ? '' : `: ${s.error}`)))),
        r.ok ? el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('checkCircle'), 'וואטסאפ חובר. שלח הודעה למספר העסקי מטלפון אחר כדי לבדוק שהיא מגיעה למסך "הודעות".')
          : el('p', { class: 'notice notice-warn', style: { margin: 0 } }, icon('alert'), 'הערכים נשמרו, אבל לא כל השלבים הצליחו. אפשר לתקן ולנסות שוב.'));
      onDone?.();
    } catch (err) { toast(err.message, { kind: 'error', duration: 12_000 }); }
  };
  const d = dialog({ title: 'חיבור וואטסאפ', size: 'lg', body: el('div', { style: { display: 'grid', gap: '14px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'מדביקים כאן שלושה ערכים מהאפליקציה שלך אצל Meta. המערכת שומרת אותם מוצפנים, ומגדירה לבד את כתובת ההודעות הנכנסות ואת כל השאר.'),
    field('1. מזהה האפליקציה (App ID)', appId, { hint: 'developers.facebook.com ← האפליקציה ← App settings ← Basic. מספר ארוך.' }),
    field('2. סוד האפליקציה (App secret)', appSecret, { hint: 'באותו מסך: App secret ← Show.' }),
    field('3. מפתח גישה קבוע', token, { hint: 'business.facebook.com ← Settings ← Users ← System users ← Generate token. תוקף: Never. הרשאות: whatsapp_business_messaging ו־whatsapp_business_management.' }),
    el('details', {}, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'רק אם צריך'), el('div', { class: 'form-grid', style: { marginTop: '10px' } },
      field('מזהה חשבון הוואטסאפ העסקי', wabaId, { hint: 'אם הבדיקה לא מוצאת את החשבון לבד' }), field('קוד אימות דו־שלבי של המספר (6 ספרות)', pin, { hint: 'אם המספר עוד לא נרשם לשליחה דרך ה־API' }))),
    result),
    actions: [button('בדיקה', check, { iconName: 'search', busyLabel: 'בודק…' }), button('חיבור', save, { variant: 'primary', iconName: 'check', busyLabel: 'מחבר…' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
  return d;
}

/** תמונה מרובעת 640 על 640 על רקע לבן (תמונה שקופה מוצגת בוואטסאפ על רקע שחור), כ־JPEG */
async function squarePhoto(file) {
  const bitmap = await createImageBitmap(file);
  const side = 640;
  const canvas = document.createElement('canvas');
  canvas.width = side; canvas.height = side;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, side, side);
  const scale = Math.min(side / bitmap.width, side / bitmap.height);
  const w = bitmap.width * scale, h = bitmap.height * scale;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, (side - w) / 2, (side - h) / 2, w, h);
  return canvas.toDataURL('image/jpeg', 0.9);
}

/** פרופיל העסק בוואטסאפ: מה שהנמענים רואים כשהם פותחים את פרטי המספר */
export async function openWaProfile() {
  let r;
  try { r = await api('GET', '/api/wa/profile'); } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const p = r.profile ?? {};
  let photo = null;
  const preview = el('img', { class: 'wa-photo', alt: 'תמונת הפרופיל', src: p.profile_picture_url || '/icon-192.png' });
  const pick = el('input', { type: 'file', accept: 'image/png,image/jpeg', class: 'input', 'aria-label': 'תמונת פרופיל חדשה',
    onchange: async e => { const f = e.target.files[0]; if (!f) return; try { photo = await squarePhoto(f); preview.src = photo; } catch { toast('לא הצלחנו לקרוא את התמונה', { kind: 'error' }); } } });
  const about = input({ maxlength: 139, value: p.about ?? '', placeholder: 'למשל: הנהלת הישיבה המרכזית תומכי תמימים 770' });
  const description = textarea({ rows: 3, maxlength: 512, value: p.description ?? '' });
  const address = input({ maxlength: 256, value: p.address ?? '' });
  const email = input({ type: 'email', dir: 'ltr', maxlength: 128, value: p.email ?? '' });
  const site = input({ type: 'url', dir: 'ltr', value: (p.websites ?? [])[0] ?? '', placeholder: 'https://' });
  const vertical = select([['EDU', 'חינוך'], ['NONPROFIT', 'ארגון ללא כוונת רווח'], ['OTHER', 'אחר']], { value: p.vertical ?? 'EDU' });
  const d = dialog({ title: 'פרופיל העסק בוואטסאפ', size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
    el('div', { class: 'wa-photo-row' }, preview, el('div', { style: { display: 'grid', gap: '6px' } }, field('תמונת פרופיל', pick, { hint: 'JPG או PNG. התמונה מותאמת לריבוע על רקע לבן.' }))),
    field('אודות (עד 139 תווים)', about), field('תיאור', description),
    el('div', { class: 'form-grid' }, field('כתובת', address), field('מייל', email), field('אתר', site), field('סוג העסק', vertical)),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'השם שמוצג בוואטסאפ ("עדכוני הנהלה קבוצה") משתנה רק אצל Meta, ודורש את אישורה.')),
    actions: [button('שמירה', async () => {
      try {
        await api('POST', '/api/wa/profile', { about: about.value, description: description.value, address: address.value, email: email.value, websites: site.value ? [site.value] : [], vertical: vertical.value, photo });
        d.close(); toast('הפרופיל עודכן. בוואטסאפ זה יכול לקחת כמה דקות.');
      } catch (err) { toast(err.message, { kind: 'error', duration: 12_000 }); }
    }, { variant: 'primary', busyLabel: 'שומר…' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
}
