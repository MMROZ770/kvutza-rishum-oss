// מסך הבוט ← ערוץ הרבנים: עדכון טלפונים של תלמידים מההודעות, עם איש הקשר באיבנט והקבוצות שלו (round 11 P3).
// כל מה שהבוט הישן קבע בקוד הוא כאן הגדרה עם ברירת המחדל שלו: מי רשאי, כמה זוגות בהודעה, מה עושים בטלפון הקודם, איבנט (איש קשר,
// מחיקת הישן, חובת מיפוי), המיפוי של ישיבת מוצא / קבוצת רישום לקבוצות באיבנט, הנוסחים ומילות הפקודה, והעדכונים האחרונים (להמשיך / לבטל).
import { el, api, load, icon, button, field, input, select, toast, confirmDialog, emptyState, hebrewDateTime } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { switchRow, savedText } from './bot.mjs';
import { PHONE_WHO, PHONE_ALT_TAKEN, PHONE_RULE_BY, PHONE_TEXTS, PHONE_COMMANDS, pairKey } from '../bot-shared.mjs';

const STATE = { open: ['ממתין', 'pill-late'], stopped: ['נעצר', 'pill-absent'], done: ['הושלם', 'pill-present'], dropped: ['בוטל', 'pill-none'] };
const sub = (title, ...children) => el('div', { class: 'bt-ph-sub' }, el('h3', {}, title), ...children);

/** buttons in a row: one is pressed (as the channel tab's segmented choices) */
function seg(options, value, onPick, label) {
  const wrap = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': label });
  for (const [k, text, hint] of options) {
    const b = el('button', { type: 'button', 'aria-pressed': String(value === k), title: hint ?? '' }, text);
    b.addEventListener('click', async () => { if (b.getAttribute('aria-pressed') === 'true') return; if (await onPick(k)) for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === b)); });
    wrap.append(b);
  }
  return wrap;
}

export default async function phonesSection(state, save) {
  const p = () => state.cfg.staff.phones;
  let data;
  try { data = await load('/api/bot/phones', { fresh: true }); }
  catch (e) { return el('section', { class: 'card bt-section bt-phones', id: 'bot-phones' }, el('header', { class: 'card-head' }, el('h2', {}, 'טלפונים של תלמידים ואיבנט')), el('div', { class: 'card-body' }, el('p', { class: 'notice bt-notice', role: 'alert' }, icon('alert', { size: 18 }), `לא נטען: ${e.message}`))); }
  const savePhones = patch => save({ phones: patch });
  const groupName = id => data.evantGroups?.find(g => g.id === id)?.name ?? null;

  // ===== מי רשאי ומה בכל הודעה =====
  const users = state.data.staffUsers;
  const chosen = new Set(p().users);
  const boxes = users.map(u => {
    const b = el('input', { type: 'checkbox', checked: chosen.has(u.id), 'aria-label': u.name });
    b.addEventListener('change', async () => { b.disabled = true; const next = new Set(p().users); if (b.checked) next.add(u.id); else next.delete(u.id); if (!(await savePhones({ users: [...next] }))) b.checked = !b.checked; b.disabled = false; });
    return { u, b };
  });
  const setAll = async on => { if (await savePhones({ users: on ? users.map(u => u.id) : [] })) for (const x of boxes) x.b.checked = on; };
  const usersBox = el('div', { class: 'bt-ph-users', hidden: p().who !== 'chosen' },
    el('div', { class: 'bt-ph-users-bar' }, button('בחירת כולם', () => setAll(true), { size: 'sm', variant: 'quiet' }), button('ניקוי', () => setAll(false), { size: 'sm', variant: 'quiet' })),
    users.length ? el('div', { class: 'bt-ph-users-list' }, boxes.map(({ u, b }) => el('label', { class: 'check bt-ph-user' }, b, el('span', {}, u.name)))) : el('p', { class: 'muted' }, 'אין אנשי צוות עם מספר טלפון.'));
  const maxPairs = input({ type: 'number', min: 1, max: 30, value: p().maxPairs, inputmode: 'numeric', class: 'input bt-num', 'aria-label': 'זוגות בהודעה אחת' });
  maxPairs.addEventListener('change', () => { const n = Number(maxPairs.value); if (Number.isInteger(n) && n >= 1 && n <= 30) savePhones({ maxPairs: n }); else { maxPairs.value = p().maxPairs; toast('מספר בין 1 ל־30', { kind: 'error' }); } });

  // ===== הטלפון הקודם =====
  const altBox = el('div', { hidden: !p().keepOld }, field('כשיש כבר טלפון נוסף אחר', seg(PHONE_ALT_TAKEN, p().altTaken, k => savePhones({ altTaken: k }), 'כשיש כבר טלפון נוסף אחר'),
    { hint: PHONE_ALT_TAKEN.find(a => a[0] === p().altTaken)?.[2] }));

  // ===== המיפוי לקבוצות באיבנט =====
  let rows = p().rules.map(r => ({ ...r, groups: [...r.groups] }));
  const list = el('div', { class: 'bt-ph-rules' });
  const missingLine = el('p', { class: 'field-hint bt-ph-missing' });
  const pairLine = el('div', { class: 'bt-ph-pairs' });
  const bar = el('div', { class: 'bt-save-bar', hidden: true },
    button('שמירה', async () => {
      if (await savePhones({ rules: rows.filter(r => r.groups.length && (r.by === 'all' || r.key)) })) { rows = p().rules.map(r => ({ ...r, groups: [...r.groups] })); bar.hidden = true; render(); }
    }, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }),
    button('ביטול', () => { rows = p().rules.map(r => ({ ...r, groups: [...r.groups] })); bar.hidden = true; render(); }, { variant: 'quiet', size: 'sm' }));
  const dirty = () => { bar.hidden = false; };
  const keysOf = by => (by === 'yeshiva' ? data.yeshivot : by === 'group' ? data.groups : []).map(x => [x.id, x.name]);
  function chip(id, onRemove) {
    const name = groupName(id);
    const unknown = !!data.evantGroups && !name;
    return el('span', { class: `bt-ph-chip${unknown ? ' bt-ph-chip-bad' : ''}`, title: unknown ? 'הקבוצה לא נמצאה באיבנט' : '' },
      el('span', { dir: 'auto' }, name ? `${name} (${id})` : `קבוצה ${id}${unknown ? ' · לא נמצאה' : ''}`),
      el('button', { type: 'button', class: 'bt-ph-chip-x', 'aria-label': `הסרת ${name ?? id}`, onclick: onRemove }, icon('x', { size: 14 })));
  }
  function adder(r) {
    const add = id => { if (Number.isInteger(id) && id > 0 && !r.groups.includes(id)) { r.groups.push(id); dirty(); render(); } };
    if (data.evantGroups?.length) {
      return select([['', 'הוספת קבוצה…'], ...data.evantGroups.filter(g => !r.groups.includes(g.id)).map(g => [g.id, `${g.name} (${g.id})`])],
        { 'aria-label': 'הוספת קבוצה', class: 'input bt-ph-add', onchange: e => add(Number(e.target.value)) });
    }
    const num = input({ type: 'number', min: 1, inputmode: 'numeric', placeholder: 'מספר קבוצה', class: 'input bt-ph-num', 'aria-label': 'מספר קבוצה באיבנט' });
    return el('div', { class: 'bt-ph-add-row' }, num, button('הוספה', () => { add(Number(num.value)); }, { size: 'sm', iconName: 'plus' }));
  }
  // round 11 (bot-selfreg): a 'group+yeshiva' row (key "group|yeshiva"): by default the alumni group, and a yeshiva without a row in it yet
  const pairDefault = r => {
    const g = data.groups.find(x => /בוגר/.test(x.name)) ?? data.groups.at(-1);
    const y = data.yeshivot.find(x => !rows.some(o => o !== r && o.by === 'group+yeshiva' && o.key === pairKey(g?.id, x.id))) ?? data.yeshivot[0];
    return g && y ? pairKey(g.id, y.id) : '';
  };
  function ruleRow(r, i) {
    const kind = select(PHONE_RULE_BY, { value: r.by, 'aria-label': 'למי', class: 'input bt-ph-kind',
      onchange: e => { r.by = e.target.value; r.key = r.by === 'all' ? '' : r.by === 'group+yeshiva' ? pairDefault(r) : (keysOf(r.by).find(([k]) => !rows.some(x => x !== r && x.by === r.by && x.key === k))?.[0] ?? keysOf(r.by)[0]?.[0] ?? ''); dirty(); render(); } });
    let keys = [];
    if (r.by === 'group+yeshiva') {
      const part = k => r.key.split('|')[k] ?? '';
      keys = [select(keysOf('group'), { value: part(0), 'aria-label': 'קבוצת רישום', class: 'input bt-ph-key', onchange: e => { r.key = pairKey(e.target.value, part(1)); dirty(); } }),
        select(keysOf('yeshiva'), { value: part(1), 'aria-label': 'ישיבת מוצא', class: 'input bt-ph-key', onchange: e => { r.key = pairKey(part(0), e.target.value); dirty(); } })];
    } else if (r.by !== 'all') keys = [select(keysOf(r.by), { value: r.key, 'aria-label': r.by === 'yeshiva' ? 'ישיבת מוצא' : 'קבוצת רישום', class: 'input bt-ph-key', onchange: e => { r.key = e.target.value; dirty(); } })];
    const del = el('button', { type: 'button', class: 'icon-btn bt-ph-del', 'aria-label': 'הסרת השורה', title: 'הסרת השורה', onclick: () => { rows.splice(i, 1); dirty(); render(); } }, icon('trash', { size: 18 }));
    return el('div', { class: 'bt-ph-rule' }, el('div', { class: `bt-ph-rule-head${!keys.length ? ' bt-ph-rule-head-all' : keys.length > 1 ? ' bt-ph-rule-head-pair' : ''}` }, kind, ...keys),
      el('div', { class: 'bt-ph-chips' }, r.groups.length ? r.groups.map(g => chip(g, () => { r.groups = r.groups.filter(x => x !== g); dirty(); render(); })) : el('span', { class: 'muted small' }, 'עוד אין קבוצות בשורה הזו')),
      el('div', { class: 'bt-ph-rule-foot' }, adder(r), del));
  }
  function render() {
    list.replaceChildren(...(rows.length ? rows.map(ruleRow) : [el('p', { class: 'muted bt-ph-empty' }, 'עוד אין מיפוי. בלי מיפוי (כשחובת המיפוי פעילה) הבוט שואל במקום להכין עדכון.')]));
    const mapped = new Set(rows.filter(r => r.by === 'yeshiva' && r.groups.length).map(r => r.key));
    const without = data.yeshivot.filter(y => !mapped.has(y.id)).map(y => y.name);
    missingLine.textContent = without.length ? `ישיבות בלי קבוצות (${without.length} מתוך ${data.yeshivot.length}): ${without.slice(0, 12).join(', ')}${without.length > 12 ? '…' : ''}` : 'לכל ישיבות המוצא יש קבוצות.';
    const paired = new Map();
    for (const r of rows.filter(x => x.by === 'group+yeshiva' && x.groups.length)) { const [g, y] = r.key.split('|'); paired.set(g, new Set([...(paired.get(g) ?? []), y])); }
    pairLine.replaceChildren(...[...paired].map(([g, ys]) => { const miss = data.yeshivot.filter(y => !ys.has(y.id)).map(y => y.name); const gName = data.groups.find(x => x.id === g)?.name ?? g;
      return el('p', { class: 'field-hint bt-ph-missing' }, miss.length ? `${gName}: ישיבות בלי שורה של קבוצה וישיבה (${miss.length}): ${miss.slice(0, 12).join(', ')}${miss.length > 12 ? '…' : ''}` : `${gName}: לכל ישיבות המוצא יש שורה.`); }));
  }
  render();
  const addRow = button('הוספת שורה', () => {
    const free = data.yeshivot.find(y => !rows.some(r => r.by === 'yeshiva' && r.key === y.id));
    rows.push(free ? { by: 'yeshiva', key: free.id, groups: [] } : { by: 'group', key: data.groups[0]?.id ?? '', groups: [] });
    dirty(); render();
    list.lastElementChild?.querySelector('select')?.focus();
  }, { size: 'sm', iconName: 'plus', variant: 'secondary' });

  // ===== נוסחים ופקודות =====
  const texts = el('details', { class: 'bt-ph-more' }, el('summary', {}, 'נוסחים קבועים ומילות פקודה'),
    el('p', { class: 'field-hint' }, 'הבוט שולח את הנוסחים כמו שהם (בלי מודל). ממלאי מקום: {שם} {מספר} {אפשרויות} {בעלים} {ישיבה} {פירוט} {המשך} {ביטול}. במילות פקודה: כמה אפשרויות מופרדות בפסיק; הראשונה מוצגת בנוסחים.'),
    el('div', { class: 'bt-texts' },
      Object.entries(PHONE_COMMANDS).map(([k, [label]]) => field(`פקודה: ${label}`, savedText(p().commands[k], v => savePhones({ commands: { [k]: v } }), { rows: 1, maxlength: 300, label }))),
      Object.entries(PHONE_TEXTS).map(([k, [label]]) => field(label, savedText(p().texts[k], v => savePhones({ texts: { [k]: v } }), { rows: 2, maxlength: 600, label })))));

  // ===== העדכונים האחרונים =====
  const act = async (what, job) => {
    if (what === 'drop' && !(await confirmDialog({ title: 'לבטל את העדכון שנעצר?', message: 'מה שכבר בוצע (במערכת ובאיבנט) נשאר. השלבים שנותרו לא יבוצעו, ואפשר יהיה לבקש עדכון חדש לאותו תלמיד.', confirmLabel: 'לבטל את העדכון', danger: true }))) return;
    try { const r = await api('POST', `/api/student/phones/${what}`, { jobId: job.id }); toast(r.reply, { kind: r.ok ? 'ok' : 'error', duration: 8000 }); ctx.softReload?.(); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const jobs = data.jobs.length ? el('ul', { class: 'bt-ph-jobs' }, data.jobs.map(j => el('li', { class: 'bt-ph-job' },
    el('div', { class: 'bt-ph-job-head' }, el('span', { class: `pill ${STATE[j.state]?.[1] ?? 'pill-none'}` }, STATE[j.state]?.[0] ?? j.state),
      el('span', { class: 'muted small' }, `${hebrewDateTime(j.at)}${j.by ? ` · ${j.by}` : ''}${j.evant ? '' : ' · בלי איבנט'}`),
      ['open', 'stopped'].includes(j.state) ? el('span', { class: 'bt-ph-job-actions' }, button('להמשיך', () => act('resume', j), { size: 'sm', variant: 'secondary', iconName: 'refresh', busyLabel: 'ממשיך…' }),
        button('לבטל', () => act('drop', j), { size: 'sm', variant: 'quiet' })) : null),
    el('ul', { class: 'bt-ph-items' }, j.items.map(i => el('li', {}, el('strong', {}, i.name), ' ', el('a', { href: `tel:${i.phone.replace(/-/g, '')}`, dir: 'ltr' }, i.phone),
      el('span', { class: 'muted' }, ` · ${i.state === 'done' ? 'הושלם' : i.state === 'dropped' ? 'בוטל' : `${i.state === 'stopped' ? 'נעצר' : 'ממתין'} בשלב ${i.stageLabel}${i.error ? ` (${i.error})` : ''}${i.left.length ? `; נשאר: ${i.left.join(', ')}` : ''}`}`)))))))
    : emptyState('phone', 'עוד אין עדכוני טלפונים', 'כשאיש צוות יעדכן טלפון דרך הבוט, העדכון ושלביו יופיעו כאן.');

  return el('section', { class: 'card bt-section bt-phones', id: 'bot-phones' },
    el('header', { class: 'card-head' }, el('h2', {}, 'טלפונים של תלמידים ואיבנט')),
    el('div', { class: 'card-body' },
      el('p', { class: 'field-hint bt-section-hint' }, 'איש צוות כותב לבוט שם ומספר (גם כמה זוגות בהודעה אחת), והבוט מכין עדכון אחד עם קוד: המספר נשמר בכרטיס התלמיד, איש הקשר באיבנט נוצר ומצורף לקבוצות, ואיש הקשר הישן נמחק. שם לא ברור, מספר חסר או מספר של מישהו אחר: הבוט שואל ולא מנחש. ההפעלה עצמה: הנושא "עדכון טלפונים של תלמידים" למעלה.'),
      state.cfg.staff.topics.phones === false ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('info', { size: 18 }), 'הנושא כבוי: הבוט לא מעדכן טלפונים כרגע.') : null,
      sub('מי רשאי',
        field('מי יכול לעדכן טלפונים בבוט', seg(PHONE_WHO, p().who, async k => { const ok = await savePhones({ who: k }); if (ok) usersBox.hidden = k !== 'chosen'; return ok; }, 'מי רשאי'),
          { hint: 'תמיד רק לתלמידים שבהיקף שלו, ורק עם הרשאת עריכת פרטי תלמידים.' }),
        usersBox,
        field('זוגות של שם ומספר בהודעה אחת', maxPairs, { hint: 'כמו בבוט הישן: עד 10. כל הזוגות של הודעה מקבלים קוד אחד.' })),
      sub('הטלפון הקודם',
        switchRow('לשמור את המספר הקודם כטלפון הנוסף', 'כמו בבוט הישן: המספר הראשי הקודם לא נמחק אלא נשמר בכרטיס כטלפון נוסף', p().keepOld, async v => { const ok = await savePhones({ keepOld: v }); if (ok) altBox.hidden = !v; return ok; }),
        altBox),
      sub('איבנט',
        !data.evant ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), 'החיבור לאיבנט לא מוגדר. כשהתחזוקה באיבנט פעילה, הבוט לא יכין עדכון עד שיהיה חיבור.') : null,
        data.evantError ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), `רשימת הקבוצות לא התקבלה מאיבנט: ${data.evantError}`) : null,
        switchRow('לתחזק את איש הקשר באיבנט', 'ליצור או לאמת את איש הקשר של המספר החדש ולצרף אותו לקבוצות. כבוי: רק המספר בכרטיס התלמיד', p().evant, v => savePhones({ evant: v })),
        switchRow('למחוק את איש הקשר הישן', 'מחיקה רכה באיבנט, רק אחרי שהחדש אומת, ורק כשהמספר הישן לא שייך לאף אחד אחר במערכת', p().deleteOld, v => savePhones({ deleteOld: v })),
        switchRow('חובת מיפוי לישיבת המוצא', 'כמו בבוט הישן: תלמיד שלישיבת המוצא שלו אין קבוצות כאן מקבל שאלה במקום עדכון. כבוי: מצרפים רק לקבוצות שמוגדרות לו', p().needMapping, v => savePhones({ needMapping: v }))),
      sub('קבוצות באיבנט לפי ישיבה וקבוצה',
        el('p', { class: 'field-hint' }, 'לכל תלמיד: הקבוצות של "כל התלמידים", של ישיבת המוצא שלו (למשל קבוצת הישיבה וקבוצת השיעור של כותי) ושל קבוצת הרישום שלו (למשל קבוצת הרב). "קבוצה וישיבה": קבוצת רישום יחד עם ישיבת מוצא, למשל בוגר של "בוגרי קבוצה" מצפת ← "בוגרי קבוצה - צפת"; למי שהיא מתאימה, שורות הישיבה הרגילות לא חלות. שורה בלי קבוצות לא נשמרת.'),
        list, missingLine, pairLine, el('div', { class: 'bt-ph-rules-bar' }, addRow, bar),
        switchRow('"כל התלמידים" גם למי שיש לו שורת קבוצה וישיבה', 'כבוי: מי שמתאימה לו שורת קבוצה וישיבה מקבל רק אותה (ואת קבוצת הרישום), בלי הקבוצות של כל התלמידים', p().pairAll, v => savePhones({ pairAll: v })),
        switchRow('בקבוצה עם שורות "קבוצה וישיבה": בלי קבוצות הישיבה הרגילות', 'תלמיד בקבוצת רישום כזו (למשל בוגרי קבוצה) שלישיבה שלו עוד אין שורה לא מקבל את קבוצת הישיבה של השנה הנוכחית; כשחובת המיפוי פעילה, הבוט שואל', p().pairStrict, v => savePhones({ pairStrict: v }))),
      texts,
      sub('עדכונים אחרונים', jobs)));
}
