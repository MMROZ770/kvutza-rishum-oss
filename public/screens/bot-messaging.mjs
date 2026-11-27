// מסך הבוט ← ערוץ הרבנים ← הודעות מהבוט (סבב 11, P1/P2): מה מותר לשלוח מהבוט ולמי, מגבלות, החתימה, הקבוצות באיבנט שמותר
// לשלוח אליהן (עם כינויים), הנוסחים הקבועים, וההודעות המתוזמנות. כל ערך כאן הוא הגדרה (cfg.staff.messaging), עם ברירת מחדל של הבוט הישן.
// חלוניות פתוחות גם מהכתובת: /bot/staff?who=<יכולת> · ?groups=add · ?group=<מזהה> · ?group=new
import { el, api, button, field, input, textarea, select, dialog, toast, confirmDialog, emptyState } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param } from '../nav.mjs';
import { switchRow, savedText } from './bot.mjs';
import { MESSAGING_CAPS, MESSAGING_TEXTS } from '../bot-shared.mjs';

const section = (title, hint, ...children) => el('section', { class: 'card bt-section bm-section' }, el('header', { class: 'card-head' }, el('h2', {}, title)),
  el('div', { class: 'card-body' }, hint ? el('p', { class: 'field-hint bt-section-hint' }, hint) : null, ...children));
const withParam = (key, value, open) => { setParams({ [key]: value }, { push: true }); const d = open(); Promise.resolve(d).then(x => x?.root?.addEventListener('close', () => setParams({ [key]: null }))); return d; };
/** a text with phone numbers kept left to right inside the Hebrew line */
const withPhones = text => String(text ?? '').split(/(\+[\d-]{7,})/).map((part, i) => (i % 2 ? el('bdi', { dir: 'ltr' }, part) : part));
const STATUS = { scheduled: ['ממתינה', 'pill-late'], sending: ['נשלחת', 'pill-late'], sent: ['נשלחה', 'pill-present'], failed: ['נכשלה', 'pill-absent'], uncertain: ['לא ודאי', 'pill-absent'], late: ['לא נשלחה בזמן', 'pill-absent'], cancelled: ['בוטלה', 'pill-none'] };

/** the blocks of the staff tab. save(patch) saves cfg.staff (patch = { messaging: {...} }). */
export default async function messagingBlocks(state, save) {
  const m = () => state.cfg.staff.messaging;
  const put = patch => save({ messaging: patch });
  const senders = state.data.staffUsers.filter(u => u.can?.messages);
  const nameOf = id => state.data.staffUsers.find(u => u.id === id)?.name ?? id;
  const whoText = ids => (!ids?.length ? 'כל מי שמורשה לשלוח הודעות' : ids.length <= 2 ? ids.map(nameOf).join(', ') : `${ids.length} אנשי צוות`);

  /** a dialog of checkboxes (select all / clear): who may use it; nobody ticked = everyone with the permission */
  function whoDialog(title, ids, onSave) {
    const boxes = senders.map(u => ({ u, box: el('input', { type: 'checkbox', checked: ids.includes(u.id) }) }));
    const all = on => boxes.forEach(b => { b.box.checked = on; });
    const d = dialog({ title, size: 'sm',
      body: el('div', { class: 'bt-stack-sm' }, el('p', { class: 'muted small' }, 'בלי סימון: כל מי שיש לו הרשאה לשלוח הודעות (כמו בבוט הישן). עם סימון: רק המסומנים.'),
        el('div', { class: 'toolbar bm-who-tools' }, button('בחירת הכל', () => all(true), { size: 'sm', variant: 'quiet' }), button('ניקוי', () => all(false), { size: 'sm', variant: 'quiet' })),
        senders.length ? el('div', { class: 'bm-who-list' }, boxes.map(({ u, box }) => el('label', { class: 'check' }, box, el('span', {}, u.name))))
          : emptyState('user', 'אין אנשי צוות עם הרשאה לשלוח הודעות', 'ההרשאה ניתנת בניהול ← משתמשים.')),
      actions: [button('שמירה', async () => { if (await onSave(boxes.filter(b => b.box.checked).map(b => b.u.id))) d.close(); }, { variant: 'primary', busyLabel: 'שומר…' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
    return d;
  }
  const whoButton = (cap) => {
    const b = el('button', { type: 'button', class: 'link-btn bm-who-btn' }, whoText(m()[cap].users));
    b.addEventListener('click', () => withParam('who', cap, () => whoDialog(`מי יכול: ${MESSAGING_CAPS.find(c => c[0] === cap)[1]}`, m()[cap].users, async users => {
      const ok = await put({ [cap]: { users } }); if (ok) b.textContent = whoText(users); return ok;
    })));
    return b;
  };
  const num = (value, min, max, label, onOk) => {
    const x = input({ type: 'number', min, max, value, inputmode: 'numeric', class: 'input bt-num', 'aria-label': label });
    x.addEventListener('change', () => { const n = Number(x.value); if (Number.isInteger(n) && n >= min && n <= max) onOk(n); else { x.value = value; toast(`מספר בין ${min} ל־${max}`, { kind: 'error' }); } });
    return x;
  };

  // ===== מה מותר, למי, ומגבלות =====
  const caps = section('הודעות מהבוט', 'מה איש צוות יכול לשלוח מהבוט. כל שליחה מתבצעת רק אחרי שהוא משיב בקוד בן 3 ספרות, וכל אחד רק לפי ההרשאות שלו במערכת. "מי": בלי בחירה, כל מי שמורשה לשלוח הודעות.',
    el('div', { class: 'bm-caps' }, MESSAGING_CAPS.map(([k, label, hint]) => el('div', { class: 'bm-cap' },
      switchRow(label, hint, m()[k].enabled, v => put({ [k]: { enabled: v } })),
      el('div', { class: 'bm-who' }, el('span', { class: 'muted small' }, 'מי:'), whoButton(k))))),
    el('div', { class: 'form-grid bm-limits' },
      field('תלמידים בהודעה אחת', num(m().maxStudents, 1, 2000, 'תלמידים בהודעה אחת', n => put({ maxStudents: n })), { hint: 'בבוט הישן: עד 20 נמענים אישיים. מעבר לזה: לצמצם, לפצל או לשלוח לקבוצה' }),
      field('תזמון: עד כמה ימים קדימה', num(m().scheduleDays, 1, 90, 'ימים קדימה', n => put({ scheduleDays: n })), { hint: 'בבוט הישן: 30 יום. שעון ניו יורק; שעה כפולה ביום החלפת השעון נדחית' })),
    switchRow('יצירת איש קשר באיבנט', 'מספר אמריקאי שנכתב בהודעה ואינו איש קשר: קודם נוצר איש קשר ואז נשלחת ההודעה (כמו בבוט הישן). איש קשר שהסיר את עצמו או נחסם לא נוצר מחדש לעולם.', m().createContact, v => put({ createContact: v })));

  // ===== החתימה =====
  const sigText = input({ value: m().signature.text, maxlength: 200, dir: 'ltr', 'aria-label': 'נוסח החתימה', class: 'input bm-sig' });
  const sigBar = el('div', { class: 'bt-save-bar', hidden: true }, button('שמירה', async () => { if (await put({ signature: { text: sigText.value.trim() } })) { sigBar.hidden = true; sigText.value = m().signature.text; } }, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }),
    button('ביטול', () => { sigText.value = m().signature.text; sigBar.hidden = true; }, { variant: 'quiet', size: 'sm' }));
  sigText.addEventListener('input', () => { sigBar.hidden = sigText.value.trim() === m().signature.text; });
  const signature = section('החתימה', 'החתימה אופציונלית: נוספת רק במקום שבו כותבים {חתימה} בנוסח (או בכל הודעה, אם מפעילים זאת כאן). לפני האישור איש הצוות רואה אם ההודעה עם חתימה או בלי.',
    switchRow('חתימה בכל הודעה', 'כבוי (ברירת המחדל): החתימה נוספת רק כשאיש הצוות כותב {חתימה} בנוסח, במקום שבו כתב', m().signature.always, v => put({ signature: { always: v } })),
    field('נוסח החתימה', el('div', { class: 'bt-text' }, sigText, sigBar), { hint: 'ריק: החתימה הרגילה של איבנט' }),
    switchRow('"בלי חתימה" לפי בקשה', 'איש צוות שכותב "בלי חתימה" שולח את ההודעה הזו בלי החתימה (רק כשכתב זאת במפורש)', m().signature.allowOmit, v => put({ signature: { allowOmit: v } })));

  // ===== הקבוצות באיבנט =====
  const groupsHost = el('div', { class: 'bm-groups' });
  const drawGroups = () => {
    const list = m().groupList;
    groupsHost.replaceChildren(list.length ? el('ul', { class: 'bm-group-list' }, list.map(g => el('li', { class: 'bm-group' },
      el('div', { class: 'bm-group-main' }, el('strong', {}, g.name), el('span', { class: 'muted small ltr', dir: 'ltr' }, `#${g.id}`),
        g.aliases.length ? el('span', { class: 'bm-aliases' }, g.aliases.map(a => el('span', { class: 'tag' }, a))) : null,
        g.lesson ? el('span', { class: 'muted small' }, `שיעור ← ${list.find(x => x.id === g.lesson)?.name ?? `#${g.lesson}`}`) : null,
        g.users.length ? el('span', { class: 'muted small' }, `רק: ${whoText(g.users)}`) : null),
      el('div', { class: 'bm-group-actions' },
        button('עריכה', () => withParam('group', g.id, () => groupEditor(g)), { size: 'sm', iconName: 'edit', variant: 'quiet' }),
        button('הסרה', async () => {
          if (!(await confirmDialog({ title: 'הסרה מהרשימה', message: `להסיר את "${g.name}"? הבוט לא ישלח אליה עוד (בקבוצה עצמה באיבנט לא משתנה דבר).`, confirmLabel: 'הסרה', danger: true }))) return;
          if (await put({ groupList: m().groupList.filter(x => x.id !== g.id) })) drawGroups();
        }, { size: 'sm', iconName: 'trash', variant: 'quiet', ariaLabel: `הסרת ${g.name}` })))))
      : emptyState('users', 'עוד אין קבוצות ברשימה', 'הבוט שולח רק לקבוצות שברשימה הזו. מוסיפים מהקבוצות שבאיבנט, ונותנים כינויים ("לקבוצה", "בוגרים").'));
  };
  /** add groups from Evant (live list, with a search, select all / clear) */
  async function addFromEvant() {
    const d = dialog({ title: 'הוספת קבוצות מאיבנט', body: el('p', { class: 'muted' }, 'טוען את הקבוצות מאיבנט…'), size: 'md' });
    let data;
    try { data = await api('GET', '/api/evant/groups'); } catch (e) { d.body.replaceChildren(el('p', { class: 'field-error' }, e.message)); return d; }
    if (!data.connected) { d.body.replaceChildren(el('p', { class: 'muted' }, 'איבנט לא מחובר. אפשר להוסיף קבוצה ידנית לפי המזהה שלה.')); return d; }
    const have = new Set(m().groupList.map(g => g.id));
    const rows = data.groups.filter(g => !have.has(g.id)).map(g => ({ g, box: el('input', { type: 'checkbox' }) }));
    const search = input({ type: 'search', placeholder: 'חיפוש קבוצה', 'aria-label': 'חיפוש קבוצה' });
    const listEl = el('div', { class: 'bm-who-list bm-evant-list' }, rows.map(r => { r.row = el('label', { class: 'check' }, r.box, el('span', {}, r.g.name, r.g.members == null ? '' : el('span', { class: 'muted small' }, ` (${r.g.members})`))); return r.row; }));
    search.addEventListener('input', () => { const q = search.value.trim(); rows.forEach(r => { r.row.hidden = !!q && !r.g.name.includes(q); }); });
    const all = on => rows.forEach(r => { if (!r.row.hidden) r.box.checked = on; });
    d.body.replaceChildren(el('div', { class: 'bt-stack-sm' }, data.demo ? el('p', { class: 'muted small' }, 'הדגמה: קבוצות מדומות.') : null, search,
      el('div', { class: 'toolbar bm-who-tools' }, button('בחירת הכל', () => all(true), { size: 'sm', variant: 'quiet' }), button('ניקוי', () => all(false), { size: 'sm', variant: 'quiet' })),
      rows.length ? listEl : el('p', { class: 'muted' }, 'כל הקבוצות שבאיבנט כבר ברשימה.')));
    d.root.querySelector('.dialog-body').after(el('footer', { class: 'dialog-foot' },
      button('הוספה', async () => {
        const picked = rows.filter(r => r.box.checked).map(r => ({ id: r.g.id, name: r.g.name, aliases: [], lesson: null, users: [] }));
        if (!picked.length) { toast('לא נבחרה קבוצה', { kind: 'error' }); return; }
        if (await put({ groupList: [...m().groupList, ...picked] })) { drawGroups(); d.close(); }
      }, { variant: 'primary', busyLabel: 'שומר…' }), button('ביטול', () => d.close(), { variant: 'quiet' })));
    return d;
  }
  /** add (no g) or edit one group: name, Evant id, aliases, lesson routing, who */
  function groupEditor(g) {
    const v = g ? structuredClone(g) : { id: '', name: '', aliases: [], lesson: null, users: [] };
    const id = input({ type: 'number', inputmode: 'numeric', value: v.id, min: 1, 'aria-label': 'מזהה הקבוצה באיבנט', disabled: !!g, class: 'input bt-num' });
    const name = input({ value: v.name, maxlength: 120, 'aria-label': 'שם' });
    const aliases = textarea({ rows: 2, maxlength: 1200, value: v.aliases.join(', '), 'aria-label': 'כינויים', placeholder: 'לקבוצה, הקבוצה' });
    const lesson = select([['', 'בלי ניתוב'], ...m().groupList.filter(x => x.id !== v.id).map(x => [String(x.id), x.name])], { value: v.lesson ? String(v.lesson) : '', 'aria-label': 'קבוצת השיעור' });
    let users = [...v.users];
    const who = el('button', { type: 'button', class: 'link-btn' }, whoText(users));
    who.addEventListener('click', () => whoDialog(`מי יכול לשלוח ל${name.value || 'קבוצה'}`, users, async list => { users = list; who.textContent = whoText(users); return true; }));
    const err = el('p', { class: 'field-error', role: 'alert' });
    const d = dialog({ title: g ? `עריכה: ${g.name}` : 'הוספת קבוצה ידנית', size: 'md',
      body: el('div', { class: 'bt-stack-sm' },
        field('מזהה באיבנט', id, { hint: g ? null : 'המספר של הקבוצה באיבנט' }), field('שם', name, { hint: 'כך הקבוצה מוצגת לאיש הצוות בבקשת האישור' }),
        field('כינויים', aliases, { hint: 'מופרדים בפסיק. למשל "לקבוצה" לקבוצת השנה, "בוגרים" לקבוצת הבוגרים' }),
        field('הודעה על שיעור', lesson, { hint: 'הודעה על שיעור (לפי מילת השיעור למטה) לקבוצה הזו נשלחת לקבוצת השיעור, אלא אם נכתב "רק" או שם הקבוצה במפורש' }),
        el('div', { class: 'bm-who' }, el('span', { class: 'muted small' }, 'מי יכול לשלוח אליה:'), who), err),
      actions: [button('שמירה', async () => {
        const entry = { id: Number(id.value), name: name.value.trim(), aliases: aliases.value.split(/[,\n]+/).map(a => a.trim()).filter(Boolean), lesson: lesson.value ? Number(lesson.value) : null, users };
        if (!Number.isInteger(entry.id) || entry.id <= 0) { err.textContent = 'צריך מזהה מספרי של הקבוצה באיבנט'; return; }
        if (!entry.name) { err.textContent = 'צריך שם'; return; }
        if (!g && m().groupList.some(x => x.id === entry.id)) { err.textContent = 'הקבוצה כבר ברשימה'; return; }
        const next = g ? m().groupList.map(x => (x.id === g.id ? entry : x)) : [...m().groupList, entry];
        if (await put({ groupList: next })) { drawGroups(); d.close(); }
      }, { variant: 'primary', busyLabel: 'שומר…' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
    return d;
  }
  drawGroups();
  const lessonWord = input({ value: m().lessonWord, maxlength: 40, 'aria-label': 'מילת השיעור', class: 'input bm-lesson' });
  lessonWord.addEventListener('change', () => put({ lessonWord: lessonWord.value.trim() }));
  const groups = section('קבוצות באיבנט שמותר לשלוח אליהן', 'הבוט שולח סמס רק לקבוצות שברשימה, לפי השם או הכינוי. קבוצה שאינה ברשימה נדחית, והבוט לא מחליף אותה בקבוצה אחרת. כאן לא משתנה דבר בקבוצות עצמן באיבנט.',
    groupsHost,
    el('div', { class: 'toolbar' }, button('הוספה מאיבנט', () => withParam('groups', 'add', addFromEvant), { variant: 'primary', iconName: 'plus', size: 'sm' }),
      button('הוספה ידנית', () => withParam('group', 'new', () => groupEditor(null)), { iconName: 'edit', size: 'sm' })),
    field('מילת השיעור (ניתוב)', lessonWord, { hint: 'למשל שם המורה. "שיעור <מילה>" בבקשה מפנה את ההודעה לקבוצת השיעור של כל קבוצה. ריק: בלי ניתוב' }));

  // ===== ההודעות המתוזמנות =====
  const schedHost = el('div', { class: 'bm-sched' }, el('p', { class: 'muted' }, 'טוען…'));
  const drawSched = async () => {
    let r;
    try { r = await api('GET', '/api/scheduled-sends?history=1&source=bot'); } catch (e) { schedHost.replaceChildren(el('p', { class: 'field-error' }, e.message)); return; }
    const item = p => el('li', { class: 'bm-sched-item' },
      el('div', { class: 'bm-sched-main' }, el('span', { class: `pill ${STATUS[p.status]?.[1] ?? 'pill-none'}` }, STATUS[p.status]?.[0] ?? p.status),
        el('strong', {}, p.when), el('span', { class: 'bm-sched-what' }, withPhones(p.summary)),
        el('span', { class: 'muted small' }, [p.byName ?? p.by, p.error].filter(Boolean).join(' · '))),
      p.status === 'scheduled' ? button('ביטול', async () => {
        if (!(await confirmDialog({ title: 'ביטול הודעה מתוזמנת', message: `לבטל את "${p.summary}" (${p.when})? היא לא תישלח.`, confirmLabel: 'ביטול ההודעה', cancelLabel: 'חזרה', danger: true }))) return;
        try { await api('POST', '/api/scheduled-sends/cancel', { id: p.id }); toast('ההודעה בוטלה'); drawSched(); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { size: 'sm', variant: 'quiet', iconName: 'x' }) : null);
    schedHost.replaceChildren(
      el('h3', { class: 'bm-sub' }, 'במערכת (הודעות אישיות)'),
      r.personal.length ? el('ul', { class: 'bm-sched-list' }, r.personal.map(item)) : el('p', { class: 'muted' }, 'אין הודעות אישיות מתוזמנות מהבוט (וגם לא ב־30 הימים האחרונים).'),
      el('h3', { class: 'bm-sub' }, 'באיבנט (קבוצות)'),
      !r.evantConnected ? el('p', { class: 'muted' }, 'איבנט לא מחובר.') : r.evantError ? el('p', { class: 'field-error' }, `לא הצלחנו לקרוא את התור מאיבנט: ${r.evantError}`)
        : r.evant.length ? el('ul', { class: 'bm-sched-list' }, r.evant.map(e => el('li', { class: 'bm-sched-item' }, el('div', { class: 'bm-sched-main' }, el('strong', {}, e.when ?? ''), el('span', {}, e.groups.join(', ')), el('span', { class: 'bm-sched-what', dir: 'auto' }, e.text)))))
          : el('p', { class: 'muted' }, 'אין הודעות מתוזמנות באיבנט.'),
      el('p', { class: 'muted small' }, 'הודעה שתוזמנה באיבנט מבטלים במסך של איבנט: ', el('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer', class: 'ext-link', dir: 'ltr' }, 'Messages ← Scheduled')));
  };
  drawSched();
  const linkIn = input({ value: m().evantLink, maxlength: 300, dir: 'ltr', type: 'url', 'aria-label': 'הקישור לתור של איבנט' });
  linkIn.addEventListener('change', () => put({ evantLink: linkIn.value.trim() }));
  const sched = section('הודעות מתוזמנות', 'לקבוצות: איבנט שולח במועד (מבטלים במסך של איבנט). להודעה אישית: המערכת שולחת בדיוק במועד, גם בשבת או ביום טוב, וניתן לבטל כאן או בבוט ("בטל תזמון").',
    schedHost, el('div', { class: 'toolbar' }, button('רענון', () => drawSched(), { size: 'sm', variant: 'quiet', iconName: 'refresh' })),
    el('details', { class: 'bm-more' }, el('summary', {}, 'הקישור לתור של איבנט'), field('קישור', linkIn, { hint: 'נשלח לאיש הצוות כשהוא שואל איך מבטלים תזמון של איבנט' })));

  // ===== נוסחים =====
  const texts = section('נוסחים בהודעות מהבוט', 'משפטים קבועים שהבוט מציג בבקשת האישור וברשימת המתוזמנות. {חתימה}, {קישור}, {מספר} ו־{מקסימום} מתמלאים לבד.',
    el('details', { class: 'bm-more' }, el('summary', {}, `${Object.keys(MESSAGING_TEXTS).length} נוסחים`),
      el('div', { class: 'bt-texts' }, Object.entries(MESSAGING_TEXTS).map(([k, [label]]) => field(label, savedText(m().texts[k], v => put({ texts: { [k]: v } }), { rows: 2, label, maxlength: 600 }))))));

  // dialogs from the address
  if (!ctx.refreshing) {
    const fromUrl = (key, open) => setTimeout(() => { const d = open(); Promise.resolve(d).then(x => x?.root?.addEventListener('close', () => setParams({ [key]: null }))); }, 0);
    const who = param('who');
    if (who && MESSAGING_CAPS.some(c => c[0] === who)) fromUrl('who', () => whoDialog(`מי יכול: ${MESSAGING_CAPS.find(c => c[0] === who)[1]}`, m()[who].users, async users => put({ [who]: { users } }).then(ok => { if (ok) ctx.softReload?.(); return ok; })));
    if (param('groups') === 'add') fromUrl('groups', addFromEvant);
    const edit = m().groupList.find(g => String(g.id) === param('group'));
    if (edit || param('group') === 'new') fromUrl('group', () => groupEditor(edit ?? null));
  }
  return [caps, groups, signature, sched, texts];
}
