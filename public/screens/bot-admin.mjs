// מסך הבוט ← פקודות ודוח (/bot/admin), סבב 11 P7: כל מה שהיה קבוע בקוד של הבוט הישן, כהגדרה עם ברירת המחדל שלו.
// פקודות קבועות (מילים, מתג לכל פקודה), נוסחי העזרה והתשובות, הברכה והמשפטים, הבדיקה היומית והדוח, ותקופת השמירה של הטקסטים.
// מתג ובחירה נשמרים מיד; טקסט בכפתור "שמירה" שמופיע כשיש שינוי (ריק = ברירת המחדל, "-" = בלי השורה).
import { el, api, load, icon, button, field, input, select, toast, confirmDialog, hebrewDateTime } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { href } from '../nav.mjs';
import { saveConfig, switchRow, savedText } from './bot.mjs';
import { ADMIN_COMMANDS, COMMAND_WHO, ADMIN_TEXTS, TOPIC_HELP, STAFF_TOPICS, GREET_STYLES, AUDIT_CHECKS, AUDIT_LIMITS, AUDIT_TEXTS, AUDIT_CHANNELS, AUDIT_MODES,
  RETENTION_CHOICES, RETENTION_PARTS } from '../bot-shared.mjs';

const RETENTION_WORD = { 1: 'יום אחד', 2: 'יומיים (כמו בבוט הישן)', 7: 'שבוע', 14: 'שבועיים', 30: 'חודש', 90: '3 חודשים', 180: 'חצי שנה', 365: 'שנה', 0: 'לשמור תמיד' };
const TEXT_GROUPS = [['help', 'העזרה ("עזרה")'], ['notice', 'תשובות לפקודות'], ['admin', 'ניהול בהודעות'], ['greet', 'ברכה']];
const PARTS_WORD = { log: 'יומן', outbox: 'תור', drafts: 'טיוטות', requests: 'בקשות' };
const placeholders = text => [...new Set(String(text).match(/\{[^{}\s]+\}/g) ?? [])];

const card = (title, hint, ...children) => el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, title)),
  el('div', { class: 'card-body' }, hint ? el('p', { class: 'field-hint bt-section-hint' }, hint) : null, ...children));
const note = (text, tone = '') => el('p', { class: `notice bt-notice${tone ? ` notice-${tone}` : ''}`, role: 'status' }, icon(tone === 'info' ? 'info' : 'alert', { size: 18 }), text);
/** buttons in a row, one pressed (choice of one) */
function choice(options, value, onPick, label) {
  const wrap = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': label });
  for (const [k, text, hint] of options) {
    const b = el('button', { type: 'button', 'aria-pressed': String(value === k), title: hint ?? '' }, text);
    b.addEventListener('click', async () => { if (b.getAttribute('aria-pressed') === 'true') return; if (await onPick(k)) for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === b)); });
    wrap.append(b);
  }
  return wrap;
}
/** a number saved on change */
function numberIn(value, min, max, label, onSave) {
  const x = input({ type: 'number', min, max, value, inputmode: 'numeric', class: 'input bt-num', 'aria-label': label });
  x.addEventListener('change', async () => { const n = Number(x.value); if (Number.isInteger(n) && n >= min && n <= max) { if (!await onSave(n)) x.value = value; else value = n; } else { x.value = value; toast(`מספר בין ${min} ל־${max}`, { kind: 'error' }); } });
  return x;
}
/** a group of texts (each saved by its own button); hint: the placeholders it may use */
function textsGrid(defs, values, onSave, keys = Object.keys(defs)) {
  return el('div', { class: 'bt-texts' }, keys.map(k => {
    const [label, def] = defs[k];
    const ph = placeholders(def);
    return field(label, savedText(values[k], v => onSave(k, v.trim() === def ? '' : v), { rows: def.length > 90 || def.includes('\n') ? 3 : 2, label }),
      { hint: `${ph.length ? `ממלאי מקום: ${ph.join(' ')}. ` : ''}ריק = ברירת המחדל; "-" = בלי.` });
  }));
}

export default async function adminTab(state) {
  const info = await load('/api/bot/audit');
  const c = () => state.cfg;
  const save = (patch, opts) => saveConfig(state, patch, opts);
  const blocks = [];

  // ===== פקודות קבועות =====
  const cmdRow = cmd => {
    const cur = c().admin.commands[cmd.id];
    const words = input({ type: 'text', value: cur.words.join(', '), dir: 'auto', class: 'input ba-words', 'aria-label': `${cmd.label}: המילים` });
    const reset = el('button', { type: 'button', class: 'link-btn', hidden: cur.words.join(', ') === cmd.words.join(', ') }, 'ברירת המחדל');
    const store = async list => {
      if (await save({ admin: { commands: { [cmd.id]: { words: list } } } })) { words.value = c().admin.commands[cmd.id].words.join(', '); reset.hidden = words.value === cmd.words.join(', '); return true; }
      words.value = c().admin.commands[cmd.id].words.join(', ');
      return false;
    };
    words.addEventListener('change', () => store(words.value.split(/[,\n،]+/).map(w => w.trim()).filter(Boolean)));
    reset.addEventListener('click', () => store(cmd.words));
    return el('div', { class: 'ba-cmd' },
      switchRow(cmd.label, cmd.hint, cur.enabled, v => save({ admin: { commands: { [cmd.id]: { enabled: v } } } }, { quiet: true })),
      el('div', { class: 'ba-words-row' }, el('span', { class: 'ba-words-label' }, cmd.arg ? 'מתחיל ב:' : 'מילים:'), words, reset));
  };
  const adminTopicOff = !c().staff.topics.admin;
  blocks.push(card('פקודות קבועות', 'הודעה שהיא בדיוק אחת המילים (פסיק בין מילה למילה; סימני פיסוק בסוף לא משנים) מקבלת תשובה קבועה, בלי מודל ובלי עלות, ולא נספרת במגבלה. פקודת ניהול ממי שאין לו הרשאה: בלי תשובה בכלל, כמו בבוט הישן. כל שינוי מתבצע רק אחרי קוד בן 3 ספרות.',
    info.features.bot_commands ? null : note('הפקודות כבויות ביכולות המערכת (הגדרות ← יכולות): כל הודעה עוברת לעוזר.'),
    ...['all', 'users', 'settings'].map(who => el('div', { class: 'ba-group' }, el('h3', { class: 'bt-h' }, COMMAND_WHO[who]),
      who !== 'all' && adminTopicOff ? el('p', { class: 'field-hint' }, 'הנושא "ניהול הבוט והרשאות" כבוי ב', el('a', { href: href('/bot/staff') }, 'ערוץ הרבנים'), ', ולכן הפקודות האלה לא פעילות.') : null,
      ...ADMIN_COMMANDS.filter(x => x.who === who).map(cmdRow)))));

  // ===== נוסחים =====
  const topicHelp = el('div', { class: 'bt-texts' }, STAFF_TOPICS.map(([k, label, hint]) => {
    const def = TOPIC_HELP[k] ?? hint;
    return field(label, savedText(c().admin.topicHelp[k] ?? def, v => save({ admin: { topicHelp: { [k]: v.trim() === def ? '' : v } } }), { rows: 2, label }),
      { hint: `${placeholders(def).length ? `ממלאי מקום: ${placeholders(def).join(' ')}. ` : ''}ריק = ברירת המחדל.` });
  }));
  blocks.push(card('נוסחי העזרה והתשובות', 'כל מה שהפקודות שולחות. העזרה נבנית לבד: רק נושאים שפעילים בערוץ הרבנים ושלאיש הצוות יש בהם כלים לפי ההרשאות שלו.',
    el('details', { class: 'ba-details' }, el('summary', {}, 'שורה לכל נושא בעזרה'), topicHelp),
    ...TEXT_GROUPS.filter(([g]) => g !== 'greet').map(([g, title]) => el('details', { class: 'ba-details' }, el('summary', {}, title),
      textsGrid(ADMIN_TEXTS, c().admin.texts, (k, v) => save({ admin: { texts: { [k]: v } } }), Object.keys(ADMIN_TEXTS).filter(k => ADMIN_TEXTS[k][2] === g))))));

  // ===== ברכה ומשפטים =====
  const a = c().admin;
  const hm = (value, key, label) => { const x = input({ type: 'time', value, class: 'input bt-time', 'aria-label': label }); x.addEventListener('change', () => { if (x.value) save({ admin: { greetMorning: { [key]: x.value } } }); }); return x; };
  const phraseBox = kind => savedText(a.phrases[kind].join('\n'), v => save({ admin: { phrases: { [kind]: v.split('\n').map(x => x.trim()).filter(Boolean) } } }), { rows: 4, label: kind === 'preview' ? 'לפני הצעה' : 'אחרי ביצוע' });
  blocks.push(card('ברכה ומשפטים', null,
    el('p', { class: 'field-hint' }, c().staff.greet ? 'הברכה פעילה (המתג ב' : 'הברכה כבויה (המתג ב', el('a', { href: href('/bot/staff') }, 'ערוץ הרבנים'), '). בהודעה הראשונה בשיחה.'),
    field('צורת הפנייה', choice(GREET_STYLES, a.greetStyle, k => save({ admin: { greetStyle: k } }), 'צורת הפנייה'), { hint: GREET_STYLES.find(g => g[0] === a.greetStyle)?.[2] }),
    el('div', { class: 'bt-enc-row' }, el('span', {}, 'ברכת בוקר מ־'), hm(a.greetMorning.from, 'from', 'מהשעה'), el('span', {}, 'עד'), hm(a.greetMorning.to, 'to', 'עד השעה'), el('span', { class: 'muted' }, '(שעון ניו יורק)')),
    textsGrid(ADMIN_TEXTS, a.texts, (k, v) => save({ admin: { texts: { [k]: v } } }), ['greetMorning', 'greetOther']),
    switchRow('משפטים ידידותיים', 'כמו בבוט הישן: משפט לפני הצעה ("בשמחה, רק לוודא:") ואחרי פעולה שבוצעה, כל פעם הבא בתור. כבוי כברירת מחדל.', a.phrases.enabled, v => save({ admin: { phrases: { enabled: v } } })),
    el('div', { class: 'form-grid' }, field('לפני הצעה (משפט בכל שורה)', phraseBox('preview')), field('אחרי ביצוע (משפט בכל שורה)', phraseBox('complete')))));

  // ===== בדיקה יומית ודוח =====
  const u = c().audit;
  const last = info.last;
  const status = last
    ? el('div', { class: `ba-last${last.problems.length ? ' ba-last-bad' : ''}` }, icon(last.problems.length ? 'alert' : 'check', { size: 18 }),
      el('span', {}, `בדיקה אחרונה: ${hebrewDateTime(last.at)} · ${last.problems.length ? `${last.problems.length} דורשים טיפול` : 'הכל תקין'}${info.lastSent ? ` · דוח נשלח ${hebrewDateTime(info.lastSent.at)} (${info.lastSent.to.length} הודעות)` : ''}`))
    : el('p', { class: 'muted small' }, 'הבדיקה עוד לא רצה.');
  const preview = el('div', { class: 'bt-preview', 'aria-live': 'polite' });
  const showReport = r => {
    preview.replaceChildren(...[el('p', {}, el('strong', {}, r.subject)), el('p', { class: 'bt-bubble bt-bubble-bot', dir: 'auto' }, r.body),
      r.sent ? el('p', { class: 'muted small' }, r.sent.length ? `נשלח: ${r.sent.map(s => `${s.user} (${AUDIT_CHANNELS.find(x => x[0] === s.channel)?.[1] ?? s.channel})`).join(', ')}` : 'לא נשלח לאף אחד (אין כתובת או מספר מתאימים).') : null].filter(Boolean));
  };
  // recipients: none chosen = every manager of the settings
  const chosen = new Set(u.userIds);
  const boxes = info.admins.map(m => {
    const b = el('input', { type: 'checkbox', checked: chosen.has(m.id) });
    b.addEventListener('change', () => { if (b.checked) chosen.add(m.id); else chosen.delete(m.id); saveRecipients(); });
    return [m, b];
  });
  const saveRecipients = () => save({ audit: { userIds: [...chosen] } }, { quiet: true });
  const pickAll = on => { boxes.forEach(([m, b]) => { b.checked = on; if (on) chosen.add(m.id); else chosen.delete(m.id); }); saveRecipients(); };
  const channelChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'איך נשלח הדוח' }, AUDIT_CHANNELS.map(([k, label]) => {
    const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(u.channels.includes(k)) }, label, info.senders[k] ? null : el('span', { class: 'ba-off' }, ' (לא מחובר)'));
    b.addEventListener('click', async () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      const next = on ? [...c().audit.channels, k] : c().audit.channels.filter(x => x !== k);
      if (!next.length) { toast('צריך לפחות דרך אחת', { kind: 'error' }); return; }
      if (await save({ audit: { channels: next } }, { quiet: true })) b.setAttribute('aria-pressed', String(on));
    });
    return b;
  }));
  const checkRow = ([id, label, hint]) => {
    const limits = AUDIT_LIMITS.filter(l => l[5] === id);
    return el('div', { class: 'ba-check' }, switchRow(label, hint, u.checks[id], v => save({ audit: { checks: { [id]: v } } }, { quiet: true })),
      limits.length ? el('div', { class: 'ba-limits' }, limits.map(([key, text, min, max]) => el('label', { class: 'ba-limit' }, el('span', {}, text), numberIn(u.limits[key], min, max, text, n => save({ audit: { limits: { [key]: n } } }, { quiet: true }))))) : null);
  };
  blocks.push(card('בדיקה יומית ודוח למנהלים', 'כמו בבוט הישן: כל יום בשעה שנקבעה הבוט בודק את עצמו ושולח דוח: "אין צורך בפעולה" או מה דורש טיפול. בשבת וביום טוב לא נשלח דבר; הדוח של אותו יום יוצא בצאת השבת. כל בעיה נרשמת גם ברשימת התקלות.',
    info.features.bot_audit ? null : note('הבדיקה היומית כבויה ביכולות המערכת (הגדרות ← יכולות).'),
    status,
    switchRow('בדיקה יומית פעילה', null, u.enabled, v => save({ audit: { enabled: v } }).then(ok => { if (ok) ctx.softReload?.(); return ok; }), { strong: true }),
    el('div', { class: 'form-grid' },
      field('שעה (ניו יורק)', (() => { const x = input({ type: 'time', value: u.time, class: 'input bt-time' }); x.addEventListener('change', () => { if (x.value) save({ audit: { time: x.value } }); }); return x; })(),
        { hint: info.next ? `הבדיקה הבאה: ${hebrewDateTime(info.next)}. בבוט הישן: 08:00.` : 'בבוט הישן: 08:00.' }),
      field('בדיקה חוזרת', select([[0, 'רק פעם ביום'], ...[1, 2, 3, 4, 6, 8, 12].map(n => [n, `כל ${n === 1 ? 'שעה' : `${n} שעות`}, ודוח רק כשמשהו השתנה`])], {
        value: u.recheckHours, onchange: e => save({ audit: { recheckHours: Number(e.target.value) } }) }), { hint: 'אחרי הבדיקה היומית, עד סוף היום.' })),
    field('מתי נשלח דוח', choice(AUDIT_MODES, u.mode, k => save({ audit: { mode: k } }), 'מתי נשלח דוח'), { hint: AUDIT_MODES.find(m => m[0] === u.mode)?.[2] }),
    field('איך', channelChips, { hint: 'בבוט הישן: מייל.' }),
    el('div', { class: 'field' }, el('span', { class: 'ba-label' }, 'למי'),
      el('div', { class: 'bt-mini-actions' }, el('button', { type: 'button', class: 'link-btn', onclick: () => pickAll(true) }, 'בחירת הכל'), el('button', { type: 'button', class: 'link-btn', onclick: () => pickAll(false) }, 'ניקוי')),
      el('div', { class: 'bt-pick ba-people' }, boxes.map(([m, b]) => el('label', { class: 'check' }, b, m.name, el('span', { class: 'muted small' }, ` ${[m.email ? 'מייל' : null, m.phone ? 'טלפון' : null].filter(Boolean).join(', ') || 'אין מייל וטלפון'}`)))),
      el('p', { class: 'field-hint' }, `בלי בחירה: כל מי שמנהל את ההגדרות (בבוט הישן: הבעלים). עכשיו: ${info.recipients.join(', ') || 'אף אחד'}.`)),
    el('h3', { class: 'bt-h' }, 'מה נבדק'),
    el('div', { class: 'ba-checks' }, AUDIT_CHECKS.map(checkRow)),
    switchRow('סיכום של אתמול בדוח', 'כמה נענו, כמה בלי תשובה, תקלות ועלות, לכל ערוץ, ועלות החודש.', u.summary, v => save({ audit: { summary: v } }, { quiet: true })),
    switchRow('כל בעיה גם ברשימת התקלות', 'כך היא מופיעה גם בלוח הבקרה.', u.faults, v => save({ audit: { faults: v } }, { quiet: true })),
    el('div', { class: 'toolbar' },
      button('בדיקה עכשיו', async () => { try { showReport(await api('POST', '/api/bot/audit/run', { send: false, canary: false })); } catch (e) { toast(e.message, { kind: 'error' }); } }, { iconName: 'search', busyLabel: 'בודק…' }),
      button('שליחת הדוח עכשיו', async () => {
        if (!await confirmDialog({ title: 'שליחת הדוח עכשיו', message: `הבוט יבדוק עכשיו וישלח את הדוח אל: ${info.recipients.join(', ') || 'אף אחד'}.`, confirmLabel: 'לשלוח' })) return;
        try { const r = await api('POST', '/api/bot/audit/run', { send: true }); showReport(r); toast(`נשלחו ${r.sent.length} הודעות`); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { iconName: 'send', variant: 'quiet', busyLabel: 'שולח…' })),
    preview,
    el('details', { class: 'ba-details' }, el('summary', {}, 'נוסחי הדוח'), textsGrid(AUDIT_TEXTS, u.texts, (k, v) => save({ audit: { texts: { [k]: v } } })))));

  // ===== שמירת טקסטים =====
  const r = c().retention;
  const counts = el('p', { class: 'muted small', 'aria-live': 'polite' });
  const partBoxes = RETENTION_PARTS.map(([id, label, hint]) => {
    const b = el('input', { type: 'checkbox', checked: r.parts[id] });
    b.addEventListener('change', async () => { if (!await save({ retention: { parts: { [id]: b.checked } } }, { quiet: true })) b.checked = !b.checked; });
    return [id, b, el('label', { class: 'check ba-part' }, b, el('span', {}, el('strong', {}, label), el('span', { class: 'muted small' }, ` · ${hint}`)))];
  });
  const allParts = async on => { const parts = Object.fromEntries(partBoxes.map(([id, b]) => { b.checked = on; return [id, on]; })); await save({ retention: { parts } }, { quiet: true }); };
  blocks.push(card('שמירת הטקסטים של הבוט', 'נוסח ההודעות והתשובות נמחק אחרי התקופה (פעם ביום). נשארים: מה נעשה בכל הודעה, הסיבה, העלות והספירות. ההודעות עצמן במסך ההודעות ובאיבנט לא נמחקות. בבוט הישן: 48 שעות.',
    field('לשמור', select(RETENTION_CHOICES.map(n => [n, RETENTION_WORD[n] ?? `${n} ימים`]), { value: r.days, onchange: async e => { if (await save({ retention: { days: Number(e.target.value) } })) counts.textContent = ''; } })),
    el('div', { class: 'field' }, el('span', { class: 'ba-label' }, 'מה נמחק'),
      el('div', { class: 'bt-mini-actions' }, el('button', { type: 'button', class: 'link-btn', onclick: () => allParts(true) }, 'בחירת הכל'), el('button', { type: 'button', class: 'link-btn', onclick: () => allParts(false) }, 'ניקוי')),
      el('div', { class: 'ba-parts' }, partBoxes.map(p => p[2]))),
    el('div', { class: 'toolbar' },
      button('כמה יימחקו עכשיו?', async () => { try { const x = await api('POST', '/api/bot/retention', { dryRun: true }); counts.textContent = x.days ? `יימחקו: ${Object.entries(x.counts).map(([k, n]) => `${PARTS_WORD[k]} ${n}`).join(', ')}` : 'לשמור תמיד: לא נמחק דבר.'; } catch (e) { toast(e.message, { kind: 'error' }); } }, { iconName: 'search', variant: 'quiet', busyLabel: 'סופר…' }),
      button('מחיקה עכשיו', async () => {
        if (!c().retention.days) { toast('נבחר "לשמור תמיד"'); return; }
        if (!await confirmDialog({ title: 'מחיקת טקסטים ישנים', message: `נוסח ההודעות של הבוט מלפני ${RETENTION_WORD[c().retention.days] ?? `${c().retention.days} ימים`} יימחק לצמיתות. להמשיך?`, confirmLabel: 'למחוק', danger: true })) return;
        try { const x = await api('POST', '/api/bot/retention', { dryRun: false }); counts.textContent = `נמחקו: ${Object.entries(x.counts).map(([k, n]) => `${PARTS_WORD[k]} ${n}`).join(', ')}`; toast('נמחק'); } catch (e) { toast(e.message, { kind: 'error' }); }
      }, { iconName: 'trash', variant: 'quiet', busyLabel: 'מוחק…' })),
    counts));

  return el('div', { class: 'bt-stack' },
    el('nav', { class: 'ba-jump', 'aria-label': 'בעמוד הזה' }, [['פקודות', 0], ['נוסחים', 1], ['ברכה', 2], ['בדיקה יומית', 3], ['שמירת טקסטים', 4]].map(([label, i]) =>
      el('button', { type: 'button', class: 'chip chip-sm', onclick: () => blocks[i].scrollIntoView({ behavior: 'smooth', block: 'start' }) }, label))),
    ...blocks);
}
