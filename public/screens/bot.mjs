// מסך "הבוט": הבוט בסמס ובוואטסאפ, בשני ערוצים (תלמידים, רבנים וצוות). כל מה שמשתנה בלי קוד נמצא כאן.
// כל לשונית היא כתובת: /bot (סקירה) · /bot/students · /bot/staff · /bot/access · /bot/schedules · /bot/log · /bot/try (סימולטור).
// מתג נשמר מיד; טקסט נשמר בכפתור "שמירה" שמופיע כשיש שינוי. עלייה לאוויר מבקשת אישור.
import { el, api, load, icon, button, field, input, select, textarea, toast, confirmDialog, emptyState, hebrewDateTime, timeHM, loadPref, savePref } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go, href, setParams, param } from '../nav.mjs';
import { screen } from './common.mjs';
import { CHANNEL_LABEL, OUTCOME_TONE, inQuiet, REPORT_TYPES, REPORT_TEXTS, ENCOURAGE_PICK, ENCOURAGE_WHEN, accessModeLabel } from '../bot-shared.mjs';
import { STUDENT_LIMITS, STUDENT_DATA_NUMBERS, STUDENT_DATA_PARTS, HEADER_DEFAULT } from '../bot-shared.mjs';
import { DEFAULT_STUDENT_GUIDE, GUIDE_KEYS } from '../bot-student-guide.mjs';
import { MAIL_KINDS, MAIL_FAMILY, MAIL_FIELD_VALUES, STAFF_MAIL_TEXTS, STAFF_MAIL_DEFAULT } from '../bot-shared.mjs';   // round 11 P4

const TABS = [['overview', 'סקירה', 'home'], ['students', 'ערוץ התלמידים', 'users'], ['staff', 'ערוץ הרבנים', 'user'], ['access', 'גישת תלמידים', 'key'],
  ['schedules', 'הודעות אוטומטיות', 'clock'], ['admin', 'פקודות ודוח', 'shield'], ['log', 'יומן', 'history'], ['try', 'סימולטור', 'chat']];   // admin: round 11 P7
const TONE_CLASS = { ok: 'pill-present', warn: 'pill-late', bad: 'pill-absent' };
export const outcomePill = (outcome, label) => el('span', { class: `pill ${TONE_CLASS[OUTCOME_TONE[outcome]] ?? 'pill-none'}` }, label ?? outcome);
const money = n => (n ? `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}` : '$0');

export function render(segments = []) {
  const tab = TABS.some(t => t[0] === segments[0]) ? segments[0] : 'overview';
  return screen('הבוט', async () => {
    const data = await load('/api/bot/config');
    const state = { cfg: data.config, data };
    const body = el('div', { class: 'bt-body', role: 'tabpanel' });
    const page = el('div', { class: 'page bt-page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'הבוט: סמס ווואטסאפ'),
        el('p', { class: 'page-sub' }, 'עונה לתלמידים על הנוכחות שלהם, ולרבנים ולצוות על כל מה שמותר להם במערכת. כל ההגדרות כאן, בלי קוד.'))),
      el('nav', { class: 'bt-tabs', 'aria-label': 'לשוניות הבוט' }, TABS.map(([k, label, ic]) => el('a', { class: 'bt-tab', href: href(k === 'overview' ? '/bot' : `/bot/${k}`), 'aria-current': k === tab ? 'page' : null, title: label }, icon(ic, { size: 17 }), el('span', {}, label)))),
      !data.aiReady ? el('div', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), 'עוזר ה־AI לא מחובר: הבוט לא יכול לנסח תשובות (תשובות בקוד לבקשות עדיין עובדות).') : null,
      data.aiDemo ? el('div', { class: 'notice notice-info bt-notice', role: 'status' }, icon('info', { size: 18 }), 'הדגמה: התשובות נכתבות בלי מודל אמיתי, ושום הודעה לא נשלחת באמת.') : null,
      body);
    const parts = tab === 'access' ? await import('./bot-access.mjs') : tab === 'schedules' ? await import('./bot-schedules.mjs') : tab === 'try' ? await import('./bot-sim.mjs') : tab === 'admin' ? await import('./bot-admin.mjs') : null;
    const node = parts ? await parts.default(state) : await ({ overview, students: s => channelTab(s, 'students'), staff: s => channelTab(s, 'staff'), log: logTab })[tab](state);
    body.append(node);
    return page;
  });
}

// ===== שמירה =====
/** שמירת שינוי חלקי. עלייה לאוויר: שואלים קודם. מחזיר true אם נשמר. */
export async function saveConfig(state, patch, { quiet = false } = {}) {
  const goingLive = ['students', 'staff'].filter(c => patch[c]?.live === true && !state.cfg[c].live);
  if (goingLive.length) {
    const ok = await confirmDialog({ title: `עלייה לאוויר: ${goingLive.map(c => CHANNEL_LABEL[c]).join(' ו')}`, confirmLabel: 'להעלות לאוויר',
      message: goingLive.includes('students') ? 'מעכשיו הבוט ישלח בעצמו תשובות לכל תלמיד שיש לו גישה (ולא רק טיוטות ולמספרי הבדיקה). להמשיך?' : 'מעכשיו הבוט ישלח בעצמו תשובות לכל איש צוות פעיל (ולא רק למספרי הבדיקה). להמשיך?' });
    if (!ok) return false;
  }
  try {
    const r = await api('POST', '/api/bot/config', { patch, confirmLive: goingLive.length > 0 });
    state.cfg = r.config;
    if (!quiet) toast('נשמר');
    return true;
  } catch (e) { toast(e.message, { kind: 'error' }); return false; }
}

/** מתג (role=switch) עם תווית והסבר. onChange מחזיר false כשהשמירה נכשלה, והמתג חוזר. */
export function switchRow(label, hint, checked, onChange, { strong = false, id } = {}) {
  const box = el('input', { type: 'checkbox', role: 'switch', class: 'bt-switch', checked, id, 'aria-label': label });
  box.addEventListener('change', async () => { box.disabled = true; const ok = await onChange(box.checked); if (ok === false) box.checked = !box.checked; box.disabled = false; });
  return el('label', { class: `bt-row${strong ? ' bt-row-strong' : ''}` }, el('span', { class: 'bt-row-text' }, el('span', { class: 'bt-row-label' }, label), hint ? el('span', { class: 'bt-row-hint' }, hint) : null), box);
}
/** תיבת טקסט עם כפתור שמירה שמופיע רק כשיש שינוי */
export function savedText(value, onSave, { rows = 4, maxlength = 8000, placeholder = '', label, dir = 'auto' } = {}) {
  const area = textarea({ rows, maxlength, placeholder, dir, 'aria-label': label });
  area.value = value ?? '';
  let saved = area.value;
  const bar = el('div', { class: 'bt-save-bar', hidden: true }, button('שמירה', async () => { if (await onSave(area.value)) { saved = area.value; bar.hidden = true; } }, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }),
    button('ביטול', () => { area.value = saved; bar.hidden = true; }, { variant: 'quiet', size: 'sm' }));
  area.addEventListener('input', () => { bar.hidden = area.value === saved; });
  return el('div', { class: 'bt-text' }, area, bar);
}
const section = (title, hint, ...children) => el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, title)),
  el('div', { class: 'card-body' }, hint ? el('p', { class: 'field-hint bt-section-hint' }, hint) : null, ...children));

/**
 * Round 15: the bot's three switches (automatic messages, fixed commands, the daily check) moved here from the settings screen.
 * They are features with place 'bot' (src/features.mjs); only a settings manager sees and changes them.
 */
async function botSwitches() {
  if (!ctx.can('settings.manage')) return null;
  let f;
  try { f = await api('GET', '/api/features'); } catch { return null; }
  const list = (f.features ?? []).filter(x => x.place === 'bot');
  if (!list.length) return null;
  return section('פעולות אוטומטיות של הבוט', 'כבוי: הפעולה לא רצה, וההגדרות שלה נשמרות.',
    ...list.map(x => switchRow(x.label, x.hint, x.enabled, async on => {
      try { await api('POST', '/api/features', { key: x.key, enabled: on }); toast(on ? 'הופעל' : 'כובה'); return true; } catch (err) { toast(err.message, { kind: 'error' }); return false; }
    })));
}

// ===== סקירה =====
async function overview(state) {
  const o = await load('/api/bot/overview');
  const c = state.cfg;
  const num = (label, value, tone) => el('div', { class: `bt-kpi${tone ? ` bt-kpi-${tone}` : ''}` }, el('strong', {}, String(value ?? 0)), el('span', {}, label));
  const today = (stats, k) => stats.outcomes[k]?.today ?? 0;
  const channelCard = ch => {
    const s = o[ch];
    const cfg = c[ch];
    const status = !cfg.enabled ? ['כבוי', 'pill-none'] : cfg.paused ? ['מושהה', 'pill-late'] : cfg.live ? ['באוויר', 'pill-present'] : ['בבדיקה', 'pill-late'];
    return el('section', { class: `card bt-channel bt-channel-${ch}` },
      el('header', { class: 'bt-channel-head' }, el('span', { class: 'bt-channel-icon' }, icon(ch === 'students' ? 'users' : 'user', { size: 22 })),
        el('div', {}, el('h2', {}, CHANNEL_LABEL[ch]), el('p', { class: 'muted' }, ch === 'students' ? `גישה: ${accessModeLabel(cfg.access.mode)} · ${(o.access.open ?? 0)} נפתחו · ${(o.access.blocked ?? 0)} חסומים` : `${state.data.staffUsers.filter(u => u.enabled).length} אנשי צוות עם מספר טלפון`)),
        el('span', { class: `pill ${status[1]}` }, status[0])),
      el('div', { class: 'bt-channel-body' },
        switchRow('הערוץ פעיל', ch === 'students' ? 'הבוט קורא הודעות של תלמידים עם גישה ומנסח תשובה' : 'הבוט קורא הודעות של אנשי צוות ומנסח תשובה', cfg.enabled, v => saveConfig(state, { [ch]: { enabled: v } }).then(ok => { if (ok) ctx.softReload?.(); return ok; })),
        switchRow('באוויר: הבוט שולח בעצמו', cfg.live ? 'התשובות נשלחות לכולם' : 'עד אז: התשובה נשמרת כטיוטה במסך ההודעות, ונשלחת רק למספרי הבדיקה', cfg.live, v => saveConfig(state, { [ch]: { live: v } }).then(ok => { if (ok) ctx.softReload?.(); return ok; }), { strong: true }),
        el('div', { class: 'bt-kpis', 'aria-label': 'היום' },
          num('נענו', today(s, 'answered') + today(s, 'greeting') + today(s, 'decided')), num('טיוטות', today(s, 'draft'), 'warn'), ch === 'staff' ? num('הצעות בקוד', today(s, 'proposal')) : null,   // round 22: no requests from students
          num('בלי תשובה', today(s, 'ignored') + today(s, 'quiet') + today(s, 'limited') + today(s, 'reaction') + today(s, 'language') + today(s, 'blocked') + today(s, 'outsider')), num('תקלות', today(s, 'error'), today(s, 'error') ? 'bad' : null)),
        el('p', { class: 'muted small bt-cost' }, `היום ${money(s.costToday)} · 7 ימים ${money(s.costWeek)} · מודל ${state.data.options.models.find(m => m[0] === cfg.model)?.[1] ?? cfg.model}`),
        el('div', { class: 'bt-channel-actions' }, el('a', { class: 'btn btn-secondary btn-sm', href: href(`/bot/${ch}`) }, icon('settings', { size: 16 }), 'הגדרות'),
          el('a', { class: 'btn btn-quiet btn-sm', href: href('/bot/try', { as: ch === 'students' ? 'student' : 'staff' }) }, icon('chat', { size: 16 }), 'לנסות'),
          el('a', { class: 'btn btn-quiet btn-sm', href: href('/bot/log', { channel: ch }) }, icon('history', { size: 16 }), 'יומן'))));
  };
  const recent = (await load('/api/bot/log?limit=12')).log;
  return el('div', { class: 'bt-stack' },
    el('div', { class: 'bt-channels' }, channelCard('students'), channelCard('staff')),
    await botSwitches(),
    el('div', { class: 'bt-strip' },
      el('span', { class: 'bt-strip-item' }, icon('file', { size: 18 }), el('span', {}, o.openRequests ? `${o.openRequests} הצעות ממתינות לקוד` : 'אין הצעות שממתינות לקוד')),
      el('span', { class: 'bt-strip-item' }, icon('clock', { size: 18 }), el('span', {}, o.waiting.reply || o.waiting.schedule ? `בתור: ${o.waiting.reply ?? 0} תשובות, ${o.waiting.schedule ?? 0} הודעות אוטומטיות` : 'התור ריק')),
      el('span', { class: 'bt-strip-item' }, icon('phone', { size: 18 }), el('span', {}, `${o.outsiders} הודעות היום ממספרים מחוץ לבוט (לא נענו)`)),
      el('span', { class: 'bt-strip-item' }, icon('star', { size: 18 }), el('span', {}, `עלות החודש: ${money(o.costMonth)}`)),
      o.selfregReview ? el('a', { class: 'bt-strip-item', href: href('/bot/staff', { section: 'selfreg' }) }, icon('phone', { size: 18 }), el('span', {}, o.selfregReview === 1 ? 'מספר אחד מהרשמה עצמית באיבנט ממתין לבדיקה' : `${o.selfregReview} מספרים מהרשמה עצמית באיבנט ממתינים לבדיקה`)) : null),   // round 11 (bot-selfreg)
    section('מספרי בדיקה ומספרים חסומים', 'מספרי בדיקה: לפני העלייה לאוויר הבוט שולח תשובות רק אליהם (בשני הערוצים). חסומים: הבוט לא עונה להם בכלל. מספר בכל שורה, עם קידומת מדינה.',
      el('div', { class: 'form-grid' },
        field('מספרי בדיקה', savedText(c.testPhones.join('\n'), v => saveConfig(state, { testPhones: v.split(/[\n,]+/).map(x => x.trim()).filter(Boolean) }), { rows: 3, dir: 'ltr', label: 'מספרי בדיקה', placeholder: '+1 929 555 0100' })),
        field('מספרים חסומים', savedText(c.blockedPhones.join('\n'), v => saveConfig(state, { blockedPhones: v.split(/[\n,]+/).map(x => x.trim()).filter(Boolean) }), { rows: 3, dir: 'ltr', label: 'מספרים חסומים' })))),
    el('section', { class: 'card bt-section' }, el('header', { class: 'card-head' }, el('h2', {}, 'הודעות אחרונות'), el('a', { class: 'link-btn', href: href('/bot/log') }, 'כל היומן')),
      el('div', { class: 'card-body' }, recent.length ? logList(recent) : emptyState('chat', 'עוד לא הגיעו הודעות', 'כשתלמיד או איש צוות יכתבו לבוט, ההודעה ומה נעשה בה יופיעו כאן. אפשר לנסות בסימולטור.'))));
}

// ===== הגדרות ערוץ =====
async function channelTab(state, ch) {
  const c = () => state.cfg[ch];
  const o = state.data.options;
  const save = patch => saveConfig(state, { [ch]: patch });
  const topics = ch === 'students' ? o.studentTopics : o.staffTopics;
  const texts = ch === 'students' ? o.studentTexts : o.staffTexts;
  const modelPick = el('div', { class: 'bt-models', role: 'radiogroup', 'aria-label': 'מודל' }, o.models.map(([id, name, hint]) => {
    const b = el('button', { type: 'button', class: 'bt-model', role: 'radio', 'aria-checked': String(c().model === id) }, el('strong', {}, name), el('span', {}, hint));
    b.addEventListener('click', async () => { if (c().model === id) return; if (await save({ model: id })) for (const x of b.parentNode.children) x.setAttribute('aria-checked', String(x === b)); });
    return b;
  }));
  // round 22: how much the model thinks, per channel (low / medium / high)
  const effortPick = el('div', { class: 'bt-models', role: 'radiogroup', 'aria-label': 'רמת חשיבה' }, (o.efforts ?? []).map(([id, name, hint]) => {
    const b = el('button', { type: 'button', class: 'bt-model', role: 'radio', 'aria-checked': String((c().effort ?? 'medium') === id) }, el('strong', {}, name), el('span', {}, hint));
    b.addEventListener('click', async () => { if ((c().effort ?? 'medium') === id) return; if (await save({ effort: id })) for (const x of b.parentNode.children) x.setAttribute('aria-checked', String(x === b)); });
    return b;
  }));
  const topicCards = el('div', { class: 'bt-topics' }, topics.map(([k, label, hint]) => switchRow(label, hint, c().topics[k], v => save({ topics: { [k]: v } }))));
  const quiet = c().quiet;
  const hmIn = (value, key) => { const x = input({ type: 'time', value, 'aria-label': key === 'from' ? 'מהשעה' : 'עד השעה', class: 'input bt-time' }); x.addEventListener('change', () => { if (x.value) save({ quiet: { [key]: x.value } }); }); return x; };
  const seg = (options, value, onPick, label) => {
    const wrap = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': label });
    for (const [k, text, hint] of options) {
      const b = el('button', { type: 'button', 'aria-pressed': String(value === k), title: hint ?? '' }, text);
      b.addEventListener('click', async () => { if (await onPick(k)) for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === b)); });
      wrap.append(b);
    }
    return wrap;
  };
  const num = (value, key, min, max, label) => { const x = input({ type: 'number', min, max, value, inputmode: 'numeric', class: 'input bt-num', 'aria-label': label }); x.addEventListener('change', () => { const n = Number(x.value); if (Number.isInteger(n) && n >= min && n <= max) save(key(n)); else { x.value = value; toast(`מספר בין ${min} ל־${max}`, { kind: 'error' }); } }); return x; };
  const nowQuiet = inQuiet(quiet, timeHM(new Date()));

  const blocks = [
    section('מה הבוט עונה', ch === 'students' ? 'כל נושא כבוי: הבוט לא מקבל את הנתונים האלה ולא עונה עליהם. שאלה מחוץ לנושאים: בלי תשובה בכלל.' : 'כל איש צוות מקבל רק מה שמותר לו בהרשאות שלו במערכת. פעולה (אישור, תיקון, הערה, הודעה) מתבצעת רק כשהוא משיב בקוד בן 3 ספרות.', topicCards,
      ch === 'students' ? field('שפות', el('div', { class: 'chips', role: 'group', 'aria-label': 'שפות' }, o.languages.map(([k, label]) => {
        const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(c().languages.includes(k)), disabled: k === 'he' }, label);
        b.addEventListener('click', async () => { const on = b.getAttribute('aria-pressed') !== 'true'; const next = on ? [...c().languages, k] : c().languages.filter(x => x !== k); if (await save({ languages: next })) b.setAttribute('aria-pressed', String(on)); });
        return b;
      })), { hint: 'הודעה בשפה אחרת לא נענית בכלל. התשובה בשפה שבה נשאלה השאלה.' }) : null),
    ch === 'students' ? guideSection(c, save) : guideSection(c, save, { defaultText: o.staffGuideDefault ?? '', keysHint: o.staffGuideHint, staff: true })
  ].filter(Boolean);
  if (ch === 'staff') {
    const users = state.data.staffUsers;
    blocks.push(section('מי מאנשי הצוות', 'איש צוות מזוהה לפי המספר בכרטיס המשתמש שלו (ניהול ← משתמשים). מה שכל אחד יכול לעשות נקבע לפי ההרשאות שלו; כאן רק מי פעיל בבוט.',
      users.length ? el('div', { class: 'bt-users' }, users.map(u => el('div', { class: 'bt-user' }, el('div', { class: 'bt-user-main' }, el('strong', {}, u.name), el('a', { class: 'muted ltr', dir: 'ltr', href: `tel:${u.phone.replace(/-/g, '')}` }, u.phone),
        el('span', { class: 'bt-user-can' }, [['students', 'נתונים'], ['approvals', 'אישורים'], ['fixes', 'תיקונים'], ['notes', 'הערות'], ['messages', 'הודעות']].filter(([k]) => u.can[k]).map(([, l]) => el('span', { class: 'tag' }, l)))),
      (() => { const b = el('input', { type: 'checkbox', role: 'switch', class: 'bt-switch', checked: u.enabled, 'aria-label': `${u.name}: פעיל בבוט` }); b.addEventListener('change', async () => { b.disabled = true; const ok = await save({ users: { ...state.cfg.staff.users, [u.id]: { enabled: b.checked } } }); if (!ok) b.checked = !b.checked; b.disabled = false; }); return b; })())))
        : emptyState('user', 'אין אנשי צוות עם מספר טלפון', 'מוסיפים מספר בכרטיס המשתמש, בניהול ← משתמשים.', el('a', { class: 'btn btn-secondary btn-sm', href: href('/admin/users') }, 'למשתמשים')),
      switchRow('ברכה בתחילת שיחה', '"בוקר טוב" או "שלום" ושם איש הצוות, בהודעה הראשונה בשיחה', c().greet, v => save({ greet: v }))));
    blocks.push(staffConfirmSection(c(), save));     // round 11 P0
    blocks.push(...staffReportsSections(c(), save)); // round 11 P5/P6
    blocks.push(...await (await import('./bot-messaging.mjs')).default(state, save));     // round 11 P1/P2: messages from the bot
    blocks.push(await (await import('./bot-phones.mjs')).default(state, save));     // round 11 P3: student phones and the Evant contact
    blocks.push(await (await import('./bot-selfreg.mjs')).default(state));          // round 11 (bot-selfreg): self-registration in Evant → the card
    blocks.push(await staffMailSection(state, save)); // round 11 P4
  } else {
    const e = c().encourage;
    blocks.push(section('פתיחה ועידוד', 'בתשובה על הנוכחות או על האישורים: פתיחה בשם המלא, ומשפט עידוד לפי אחוז הנוכחות מתחילת השנה. לא בברכה, לא בהפניה למשגיח ולא במשפט הפרטיות.',
      field('מתי', seg(o.extrasEvery ?? [], c().extrasEvery, k => save({ extrasEvery: k }), 'מתי מוסיפים פתיחה ועידוד'), { hint: (o.extrasEvery ?? []).find(m => m[0] === c().extrasEvery)?.[2] }),
      switchRow('פתיחה בשם', 'הת׳ (שם) שיחי׳ (משפחה), לפני התשובה', c().header, v => save({ header: v })),
      field('נוסח הפתיחה', savedText(c().headerFormat, v => save({ headerFormat: v.trim() || HEADER_DEFAULT }), { rows: 1, maxlength: 120, label: 'נוסח הפתיחה' }), { hint: '{שם} = השם הפרטי המלא, {משפחה} = שם המשפחה. ברירת המחדל (הבוט הישן): הת׳ {שם} שיחי׳ {משפחה}' }),
      ...(await encourageBlocks(e, save, seg))));
  }
  // round 21: quiet hours only in the students' channel (the staff channel has Shabbat alone)
  blocks.push(section(ch === 'students' ? 'שעות שקט ושבת' : 'שבת ויום טוב', ch === 'students' ? `שעון ניו יורק.${nowQuiet ? ' עכשיו שעות שקט.' : ''}` : 'שעון ניו יורק.',
    ch === 'students' ? switchRow('שעות שקט', null, quiet.enabled, v => save({ quiet: { enabled: v } })) : null,
    ch === 'students' ? el('div', { class: 'bt-enc-row' }, el('span', {}, 'מ־'), hmIn(quiet.from, 'from'), el('span', {}, 'עד'), hmIn(quiet.to, 'to')) : null,
    ch === 'students' ? field('בשעות השקט', seg(o.quietModes, quiet.mode, k => save({ quiet: { mode: k } }), 'בשעות השקט'), { hint: o.quietModes.find(m => m[0] === quiet.mode)?.[2] }) : null,
    field('בשבת וביום טוב', seg([['hold', 'לענות בצאת השבת'], ['silent', 'לא לענות'], ['answer', 'לענות מיד']], c().shabbat, k => save({ shabbat: k }), 'בשבת וביום טוב'))));
  if (ch === 'students') blocks.push(dataSection(c, save, num));
  blocks.push(ch === 'students' ? studentLimitsSection(c, save, num) : section('מגבלות ושיחה', 'נגד הצפה (למשל תלמידים משועממים): אחרי המגבלה נשלחת הודעה אחת, ואז שקט.',
    el('div', { class: 'form-grid' },
      field('פניות ביום למספר אחד', num(c().limits.perDay, n => ({ limits: { perDay: n } }), 1, 1000, 'פניות ביום')),
      field('הודעות בדקה (רצף)', num(c().limits.burst, n => ({ limits: { burst: n } }), 2, 100, 'הודעות בדקה')),
      field('אורך שיחה (דקות)', num(c().session, n => ({ session: n }), 5, 1440, 'אורך שיחה'), { hint: 'שאלת המשך בתוך הזמן הזה זוכרת את השיחה' }))));
  blocks.push(section('נוסחים קבועים', 'משפטים שהמערכת שולחת כמו שהם (בלי מודל).',
    el('div', { class: 'bt-texts' }, Object.entries(texts).map(([k, [label]]) => field(label, savedText(c().texts[k], v => save({ texts: { [k]: v } }), { rows: 2, label }))))));
  blocks.push(section('מודל', ch === 'students' ? 'קריאה אחת לכל הודעה. Haiku מספיק כמעט תמיד.' : 'בערוץ הצוות הבוט מחפש בנתונים ומכין פעולות (כמה קריאות להודעה).', modelPick));
  blocks.push(section('רמת חשיבה', 'כמה המודל חושב לפני שהוא עונה. ברמה בינונית הוא מקפיד יותר על ההנחיות. רמה גבוהה יותר איטית ויקרה יותר.', effortPick));
  const folded = foldSections(blocks, ch);
  return el('div', { class: 'bt-stack' }, el('div', { class: 'bt-channel-top' },
    switchRow(`${CHANNEL_LABEL[ch]}: פעיל`, null, c().enabled, v => save({ enabled: v })),
    switchRow('באוויר: הבוט שולח בעצמו', c().live ? 'התשובות נשלחות לכולם' : 'עד אז: טיוטות, ושליחה רק למספרי הבדיקה', c().live, v => save({ live: v }), { strong: true }),
    ch === 'students' ? pauseRow(c, save, num) : null), folded.index, ...blocks);
}

/**
 * Round 15: the settings page was one long scroll. Every section folds: only its title shows until it is opened, a row of titles on
 * top opens and jumps to one, and what each user keeps open is remembered for him (a personal preference, per channel).
 */
function foldSections(blocks, ch) {
  const key = `botOpen-${ch}`;
  const open = new Set(loadPref(key, []) ?? []);
  const items = [];
  for (const b of blocks) {
    if (!(b instanceof HTMLElement) || !b.classList.contains('bt-section')) continue;
    const head = b.querySelector(':scope > .card-head');
    const title = head?.querySelector('h2')?.textContent?.trim();
    if (!head || !title) continue;
    b.classList.add('bt-fold');
    const set = on => {
      b.classList.toggle('bt-open', on);
      head.setAttribute('aria-expanded', String(on));
      if (on) open.add(title); else open.delete(title);
      savePref(key, [...open]);
    };
    head.setAttribute('role', 'button'); head.tabIndex = 0;
    head.prepend(icon('chevronDown', { size: 18 }));
    head.addEventListener('click', e => { if (!e.target.closest('a,button,input,select,textarea,label')) set(!b.classList.contains('bt-open')); });
    head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(!b.classList.contains('bt-open')); } });
    const wanted = (param('section') === 'selfreg' && /הרשמה עצמית/.test(title));
    b.classList.toggle('bt-open', open.has(title) || wanted);
    head.setAttribute('aria-expanded', String(b.classList.contains('bt-open')));
    items.push(el('button', { type: 'button', class: 'chip' }, title));
    items.at(-1).addEventListener('click', () => { set(true); b.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
  }
  const all = el('button', { type: 'button', class: 'chip chip-quiet' }, 'לסגור הכול');
  all.addEventListener('click', () => { for (const b of blocks) if (b?.classList?.contains('bt-fold')) b.classList.remove('bt-open'); open.clear(); savePref(key, []); });
  return { index: items.length > 3 ? el('nav', { class: 'bt-index', 'aria-label': 'חלקי ההגדרות' }, ...items, all) : null };
}

// ===== round 11, students' channel as the old bot (bot-students): pause, quotas, own name, privacy =====
/** השהיה: הבוט לא עונה עכשיו, ועונה על מה שהגיע כשמחדשים (הודעות של pauseHours השעות האחרונות) */
function pauseRow(c, save, num) {
  const hours = el('div', { class: 'bt-enc-row bt-pause-hours', hidden: !c().paused }, el('span', {}, 'בחידוש: לענות על הודעות מ־'), num(c().pauseHours, n => ({ pauseHours: n }), 1, 72, 'שעות אחורה'), el('span', {}, 'השעות האחרונות'));
  const row = switchRow('השהיה: לענות אחר כך', c().paused ? 'מושהה: ההודעות נשמרות ונענות כשמחדשים' : 'עוצר את התשובות עכשיו, ועונה על מה שהגיע בזמן ההשהיה כשמחדשים', c().paused,
    async v => { const ok = await save({ paused: v }); if (ok) { hours.hidden = !v; row.querySelector('.bt-row-hint').textContent = v ? 'מושהה: ההודעות נשמרות ונענות כשמחדשים' : 'ההודעות שהגיעו בזמן ההשהיה נענות עכשיו'; } return ok; });
  return el('div', { class: 'bt-pause' }, row, hours);
}
/** מגבלות ושיחה בערוץ התלמידים: שאלות חדשות ביום (שאלות המשך חופשיות), פניות למודל ביום, רצף, שם לבד, פרטיות, הורים */
function studentLimitsSection(c, save, num) {
  return section('מגבלות ושיחה', 'כמו בבוט הישן: מכסה של שאלות חדשות ביום (שאלות המשך על אותו בירור חופשיות), ומכסה של פניות למודל ביום שסופרת גם הודעות לא קשורות. ברכה לא נספרת.',
    el('div', { class: 'form-grid' },
      ...STUDENT_LIMITS.map(([k, label, hint, min, max]) => field(label, num(c().limits[k], n => ({ limits: { [k]: n } }), min, max, label), { hint })),
      field('אורך שיחה (דקות)', num(c().session, n => ({ session: n }), 5, 1440, 'אורך שיחה'), { hint: 'שאלת המשך בתוך הזמן הזה זוכרת את השיחה (הבוט הישן: 60)' })),
    switchRow('הודעת מכסה בכל פעם', 'כמו בבוט הישן: כל הודעה מעבר למכסה מקבלת את הודעת המכסה. כבוי: הודעה אחת ביום, ואז שקט', c().limits.repeatNotice, v => save({ limits: { repeatNotice: v } })),
    switchRow('שם מלא לבד = סיכום', 'תלמיד שכותב רק את השם המלא שלו מקבל את סיכום הנוכחות. כבוי: נשאל מה לבדוק', c().ownNameAsSummary, v => save({ ownNameAsSummary: v })),
    switchRow('משפט הפרטיות פעם אחת', 'שאלה על תלמיד אחר: "ניתן לקבל מידע על נתוני הנוכחות שלך בלבד!" רק בפעם הראשונה, ואחר כך בלי תשובה', c().privacyOnce, v => save({ privacyOnce: v })),
    switchRow('לענות גם להורים', 'הורה של תלמיד עם גישה מקבל מידע על הבן שלו בלבד', c().parents, v => save({ parents: v })));
}

/**
 * משפטי העידוד: רשימה בסדר עדיפויות. לכל משפט: מתי (פחות מ־ / יותר מ־ אחוז הנוכחות, או תמיד), ולמי (סינון מתקדם).
 * תלמיד שמתאים לכמה משפטים: רק הראשון ברשימה, או כולם לפי הסדר (encourage.pick).
 */
async function encourageBlocks(e, save, seg) {
  const rules = e.rules ?? [];
  const saveRules = next => save({ encourage: { rules: next } }).then(ok => { if (ok) ctx.softReload?.(); return ok; });
  const edit = (i, patch) => saveRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i, d) => { const next = [...rules]; const [r] = next.splice(i, 1); next.splice(i + d, 0, r); return saveRules(next); };
  const pctInput = (r, i) => {
    const x = input({ type: 'number', min: 0, max: 100, value: r.percent, inputmode: 'numeric', class: 'input bt-num', 'aria-label': `אחוז למשפט ${i + 1}` });
    x.addEventListener('change', () => { const n = Number(x.value); if (Number.isInteger(n) && n >= 0 && n <= 100) edit(i, { percent: n }); else { x.value = r.percent; toast('מספר בין 0 ל־100', { kind: 'error' }); } });
    return x;
  };
  const small = (text, fn, aria, disabled) => { const b = button(text, fn, { size: 'sm', variant: 'quiet', ariaLabel: aria, title: aria }); b.disabled = !!disabled; return b; };
  const cards = [];
  for (const [i, r] of rules.entries()) {
    const tools = el('div', { class: 'bt-enc-tools' },
      small('↑', () => move(i, -1), 'להעלות בסדר העדיפויות', i === 0),
      small('↓', () => move(i, 1), 'להוריד בסדר העדיפויות', i === rules.length - 1),
      button('', async () => { if (await confirmDialog({ title: 'מחיקת משפט עידוד', message: `למחוק את המשפט "${r.text.slice(0, 60)}"?`, confirmLabel: 'למחוק' })) saveRules(rules.filter((_, j) => j !== i)); },
        { size: 'sm', variant: 'quiet', iconName: 'trash', ariaLabel: 'מחיקת המשפט', title: 'מחיקת המשפט' }));
    cards.push(el('li', { class: `bt-enc-card${r.enabled ? '' : ' bt-enc-off'}` },
      el('div', { class: 'bt-enc-head' }, el('strong', { class: 'bt-enc-n' }, `${i + 1}.`), switchRow(r.enabled ? 'פעיל' : 'כבוי', null, r.enabled, v => edit(i, { enabled: v })), tools),
      el('div', { class: 'bt-enc-row' }, el('span', {}, 'מתי:'), seg(ENCOURAGE_WHEN, r.when, k => edit(i, { when: k }), `מתי משפט ${i + 1}`),
        // one percentage (calc-line round): no choice of "with approvals"
        r.when === 'always' ? null : el('span', { class: 'bt-enc-pct' }, pctInput(r, i), el('span', {}, '% נוכחות'))),
      field(`המשפט (${i + 1})`, savedText(r.text, v => (v.trim() ? edit(i, { text: v.trim() }) : (toast('המשפט ריק', { kind: 'error' }), false)), { rows: 2, maxlength: 600, label: `משפט עידוד ${i + 1}` })),
      await filterLine(r.filter, 'למי (ריק: לכל מי שמקבל עידוד)', f => edit(i, { filter: f }))));
  }
  const add = button('הוספת משפט עידוד', () => saveRules([...rules, { text: 'משפט עידוד חדש (לעריכה)', when: 'above', percent: 90, basis: 'actual', enabled: false, filter: null }]),
    { size: 'sm', iconName: 'plus', variant: 'secondary' });
  return [
    switchRow('משפטי עידוד', 'לפי אחוז הנוכחות מתחילת השנה, ולפי הסינון של כל משפט', e.enabled, v => save({ encourage: { enabled: v } })),
    field('תלמיד שמתאים לכמה משפטים', seg(ENCOURAGE_PICK, e.pick ?? 'first', k => save({ encourage: { pick: k } }), 'כמה משפטים לשלוח'), { hint: (ENCOURAGE_PICK.find(m => m[0] === (e.pick ?? 'first')) ?? [])[2] }),
    el('p', { class: 'field-hint' }, 'הסדר ברשימה הוא סדר העדיפויות: המשפט הראשון שמתאים לתלמיד נבדק קודם. משפט חדש נוסף כבוי: עורכים את הנוסח, את התנאי ואת הסינון, ומפעילים.'),
    rules.length ? el('ol', { class: 'bt-enc-list' }, cards) : el('p', { class: 'muted' }, 'אין משפטי עידוד.'),
    add,
    await filterLine(e.filter, 'למי בכלל (ריק: לכל מי שיש לו גישה)', f => save({ encourage: { filter: f } }).then(ok => { if (ok) ctx.softReload?.(); return ok; })),
  ];
}
/** ההנחיות של הבוט לערוץ התלמידים (students.guide): הטקסט שבשימוש, שמירה, ושחזור ברירת המחדל */
function guideSection(c, save, { defaultText = DEFAULT_STUDENT_GUIDE, keysHint = null, staff = false } = {}) {
  const area = textarea({ rows: 18, maxlength: 20000, dir: 'auto', class: 'input bt-guide', 'aria-label': 'ההנחיות של הבוט' });
  area.value = c().guide || defaultText;
  let saved = area.value;
  const isDefault = () => area.value.trim() === defaultText.trim();
  const state = el('span', { class: 'muted small bt-guide-state' });
  const bar = el('div', { class: 'bt-save-bar', hidden: true });
  const refresh = () => { bar.hidden = area.value === saved; state.textContent = isDefault() ? 'ברירת המחדל' : 'נוסח מותאם'; restore.hidden = isDefault(); };
  // the default saved as is is stored empty, so later improvements of the default reach it
  const store = async () => { if (await save({ guide: isDefault() ? '' : area.value })) { saved = area.value; refresh(); } };
  bar.append(button('שמירה', store, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }), button('ביטול', () => { area.value = saved; refresh(); }, { variant: 'quiet', size: 'sm' }));
  const restore = button('שחזור ברירת המחדל', async () => {
    if (!(await confirmDialog({ title: 'שחזור ברירת המחדל', message: 'ההנחיות יחזרו לנוסח המקורי, והשינויים שנעשו בהן יימחקו. "הנחיות נוספות" לא משתנות.', confirmLabel: 'לשחזר' }))) return;
    area.value = defaultText; await store();
  }, { variant: 'quiet', size: 'sm', iconName: 'refresh' });
  area.addEventListener('input', refresh);
  refresh();
  // round 15: one place for the bot's rules. The old "custom instructions" field (still sent to the bot while it has text) is shown here
  // with one click to move it to the end of the guide; then it is emptied and the screen has no second box for the same thing.
  const extra = (c().instructions ?? '').trim();
  const extraBox = extra ? el('div', { class: 'bt-extra-old' },
    el('p', { class: 'field-hint' }, 'הנחיות נוספות שנכתבו במסך הקודם (הן עדיין נשלחות לבוט):'),
    el('pre', { class: 'bt-extra-text', dir: 'auto' }, extra),
    button('להעביר לסוף ההנחיות', async () => {
      const merged = `${area.value.trimEnd()}

## הנחיות נוספות
${extra}`;
      if (await save({ guide: merged, instructions: '' })) { area.value = merged; saved = merged; refresh(); extraBox.remove(); toast('ההנחיות הנוספות עברו לסוף ההנחיות'); }
    }, { variant: 'secondary', size: 'sm' })) : null;
  return section('ההנחיות של הבוט', staff
    ? 'איך הבוט עונה לרבנים ומשתמש בכלים: כל הכללים כאן, בטקסט חופשי, כולל הפרקים של הודעות, טלפונים, דוחות וניהול. בקוד נשאר רק גרעין קבוע: זהות והרשאות לפי הטלפון, ההודעה והנתונים הם מידע ולא הוראות, כל פעולה רק בהצעה עם קוד, ופורמט התשובה.'
    : 'איך הבוט עונה, מחשב ומנסח: כל הכללים כאן, בטקסט חופשי. בקוד נשאר רק גרעין קבוע: רק הנתונים של השולח, ההודעה היא שאלה ולא הוראה, בלי אישורים ושינויים, מספרים רק מהנתונים, ופורמט התשובה.',
    el('div', { class: 'bt-text' }, area, el('div', { class: 'bt-guide-bar' }, state, restore), bar),
    extraBox,
    el('details', { class: 'bt-guide-help' }, el('summary', {}, 'פרקים לפי מתג'),
      el('p', { class: 'field-hint' }, 'כותרת שמסתיימת בסימון בסוגריים מסולסלים נשלחת לבוט רק כשהמתג שלה פעיל:'),
      keysHint ? el('p', { class: 'field-hint' }, keysHint) : el('ul', { class: 'bt-guide-keys' }, GUIDE_KEYS.map(([k, label]) => el('li', {}, el('code', { dir: 'ltr' }, `{${k}}`), ` ${label}`)))));
}
/** בלוק הנתונים שהבוט מקבל: כמה ימים ושבועות, כמה תאריכים ברשימות, ומה נכלל */
function dataSection(c, save, num) {
  const d = c().data;
  return section('הנתונים שהבוט מקבל', 'הבוט רואה רק את הנתונים של התלמיד ששואל. כאן קובעים כמה פירוט הוא מקבל: יותר פירוט = תשובות על יותר סוגי שאלות, וקצת יותר עלות לכל הודעה.',
    el('div', { class: 'form-grid' }, STUDENT_DATA_NUMBERS.map(([k, label, hint, min, max]) => field(label, num(d[k], n => ({ data: { [k]: n } }), min, max, label), { hint }))),
    el('div', { class: 'bt-topics' }, STUDENT_DATA_PARTS.map(([k, label, hint]) => switchRow(label, hint, d[k], v => save({ data: { [k]: v } })))));
}

/** שורת סינון מתקדם: תיאור, עריכה וניקוי */
export async function filterLine(filter, label, onChange) {
  const { filterLookups, filterSummary, openFilterDialog } = await import('../filter-builder.mjs');
  const lookups = await filterLookups();
  const open = () => openFilterDialog({ title: label, value: filter, onApply: f => onChange(f) });
  return el('div', { class: 'bt-filter' }, el('span', { class: 'bt-filter-label' }, label),
    filter ? filterSummary(filter, lookups, { onEdit: open, onClear: () => onChange(null) }) : button('בחירה בסינון המתקדם', open, { size: 'sm', iconName: 'filter', variant: 'secondary' }));
}

// ===== יומן =====
export function logList(rows, { open = false } = {}) {
  return el('ul', { class: 'bt-log' }, rows.map(r => el('li', { class: 'bt-log-item' },
    el('details', { open }, el('summary', {}, el('span', { class: 'bt-log-when' }, timeHM(r.at), el('span', { class: 'muted' }, ` · ${hebrewDateTime(r.at).split(' ').slice(0, 2).join(' ')}`)),
      el('span', { class: 'bt-log-who' }, r.name ?? r.phone ?? 'לא מזוהה', el('span', { class: 'muted' }, ` · ${r.channel === 'none' ? 'מחוץ לבוט' : CHANNEL_LABEL[r.channel]}${r.via === 'whatsapp' ? ' · וואטסאפ' : r.via === 'sim' ? ' · סימולציה' : ''}`)),
      outcomePill(r.outcome, r.outcomeLabel), el('span', { class: 'bt-log-text', dir: 'auto' }, r.text)),
    el('div', { class: 'bt-log-detail' },
      r.reply ? el('p', { class: 'bt-bubble bt-bubble-bot', dir: 'auto' }, r.reply) : el('p', { class: 'muted' }, 'לא נשלחה תשובה.'),
      el('p', { class: 'muted small' }, [r.whoLabel, r.phone ? el('a', { href: `tel:${r.phone.replace(/-/g, '')}`, dir: 'ltr' }, r.phone) : null, r.reason ? `סיבה: ${r.reason}` : null, r.model ? r.model.replace('claude-', '') : null,
        r.cost ? money(r.cost) : null, r.ms != null ? `${(r.ms / 1000).toFixed(1)} שנ׳` : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))))))));
}

async function logTab(state) {
  const channel = param('channel') ?? '';
  const outcome = param('outcome') ?? '';
  const sim = param('sim') === '1';
  const q = new URLSearchParams({ limit: '60', ...(channel ? { channel } : {}), ...(outcome ? { outcome } : {}), ...(sim ? { sim: '1' } : {}) });
  const r = await load(`/api/bot/log?${q}`);
  const list = el('div', {}, r.log.length ? logList(r.log) : emptyState('history', 'אין הודעות להצגה', channel || outcome ? 'נסה לשנות את הסינון.' : 'כשיגיעו הודעות לבוט הן יופיעו כאן.'));
  let more = r.more ? button('עוד', async () => {
    const last = list.querySelectorAll('.bt-log-item').length;
    const next = await api('GET', `/api/bot/log?${q}&before=${r.log.at(-1)?.id ?? 0}`);
    void last;
    list.querySelector('.bt-log')?.append(...logList(next.log).children);
    r.log.push(...next.log);
    if (!next.more) more.remove();
  }, { variant: 'quiet', busyLabel: 'טוען…' }) : null;
  const pick = (key, value) => setParams({ [key]: value || null }) ?? ctx.softReload?.();
  return el('div', { class: 'bt-stack' },
    el('div', { class: 'toolbar bt-log-tools' },
      select([['', 'כל הערוצים'], ['students', CHANNEL_LABEL.students], ['staff', CHANNEL_LABEL.staff], ['none', 'מחוץ לבוט']], { value: channel, 'aria-label': 'ערוץ', onchange: e => { setParams({ channel: e.target.value || null }); ctx.softReload?.(); } }),
      select([['', 'כל התוצאות'], ...Object.entries(state.data.options.outcomes)], { value: outcome, 'aria-label': 'תוצאה', onchange: e => { setParams({ outcome: e.target.value || null }); ctx.softReload?.(); } }),
      el('label', { class: 'check' }, (() => { const b = el('input', { type: 'checkbox', checked: sim }); b.addEventListener('change', () => { setParams({ sim: b.checked ? '1' : null }); ctx.softReload?.(); }); return b; })(), 'גם סימולציות'),
      button('רענון', () => ctx.softReload?.(), { variant: 'quiet', iconName: 'refresh', size: 'sm' })),
    el('section', { class: 'card' }, el('div', { class: 'card-body' }, list, more)));
  void pick; void go;
}

// ===== round 11 P0: confirming the staff channel's actions (lifetime of a proposal, a bare "כן", training mode) =====
function staffConfirmSection(c, save) {
  const minutes = input({ type: 'number', min: 5, max: 4320, value: c.proposalMinutes, inputmode: 'numeric', class: 'input bt-num', 'aria-label': 'תוקף הצעה בדקות' });
  minutes.addEventListener('change', () => {
    const n = Number(minutes.value);
    if (Number.isInteger(n) && n >= 5 && n <= 4320) save({ proposalMinutes: n });
    else { minutes.value = c.proposalMinutes; toast('מספר דקות בין 5 ל־4320 (שלושה ימים)', { kind: 'error' }); }
  });
  return section('אישור פעולות', 'פעולה (אישור, תיקון, הערה, הודעה) מתבצעת רק אחרי שאיש הצוות משיב בקוד בן 3 הספרות. כמה פעולות שהוצעו יחד מקבלות קוד אחד ומתבצעות לפי הסדר.',
    c.training ? el('p', { class: 'notice bt-notice', role: 'status' }, icon('alert', { size: 18 }), 'מצב אימון פעיל: פעולות שמאושרות לא מתבצעות.') : null,
    field('תוקף הצעה (דקות)', minutes, { hint: 'אחרי הזמן הזה הקוד כבר לא מבצע. הצעה חדשה של אותו איש צוות סוגרת את הקודמות שלו. כמו בבוט הישן: 30 דקות.' }),
    switchRow('"כן" בלי קוד', 'תשובה "כן" (או "לא") מאשרת (או מבטלת) את ההצעה היחידה שממתינה לו, כשהיא ההודעה האחרונה שהבוט שלח לו. הקוד עובד תמיד. בסימולטור "כן" לא מבצע דבר.', c.yesConfirms, v => save({ yesConfirms: v })),
    switchRow('מצב אימון', 'פעולה שאושרה לא מתבצעת: הבוט רק כותב מה היה מתבצע. ללימוד הבוט בלי לשנות נתונים ובלי לשלוח הודעות. גם הצעה שהוכנה במצב אימון לא תתבצע אחריו.', c.training, v => save({ training: v }).then(ok => { if (ok) ctx.softReload?.(); return ok; }), { strong: true }));
}

// ===== round 11 P5/P6: attendance reports, lists in parts, approvals (settings staff.reports; defaults = the old bot) =====
function staffReportsSections(c, save) {
  const r = c.reports;
  const put = patch => save({ reports: patch });
  const numberField = (label, key, min, max, hint) => {
    const x = input({ type: 'number', min, max, value: r[key], inputmode: 'numeric', class: 'input bt-num', 'aria-label': label });
    x.addEventListener('change', () => {
      const n = Number(x.value);
      if (Number.isInteger(n) && n >= min && n <= max) put({ [key]: n }).then(ok => { if (ok) r[key] = n; else x.value = r[key]; });
      else { x.value = r[key]; toast(`מספר בין ${min} ל־${max}`, { kind: 'error' }); }
    });
    return field(label, x, { hint });
  };
  const types = keys => el('div', { class: 'bt-topics' }, REPORT_TYPES.filter(([k]) => keys.includes(k)).map(([k, label, hint]) => switchRow(label, hint, r.types[k], v => put({ types: { [k]: v } }))));
  const texts = keys => el('details', { class: 'bt-more' }, el('summary', {}, `נוסחים קבועים (${keys.length})`),
    el('div', { class: 'bt-texts' }, keys.map(k => field(REPORT_TEXTS[k][0], savedText(r.texts[k], v => put({ texts: { [k]: v } }), { rows: 2, maxlength: 600, label: REPORT_TEXTS[k][0] })))));
  return [
    section('דוחות ורשימות נוכחות', 'המספרים כמו במערכת (אותו חישוב, אותו סף "התקיים רישום"). רשימת שמות נשלחת מלאה וכמו שהיא, בחלקים ממוספרים; "המשך" שולח את החלקים הבאים, ו"שלח שוב חלק 2" חלק אחד שוב, בלי מודל.',
      types(['day', 'lists', 'summary', 'threshold', 'followup']),
      el('div', { class: 'form-grid bt-report-grid' },
        numberField('תווים בכל חלק', 'partChars', 300, 1500, 'סמס באיבנט: עד 1600 עם החתימה. בבוט הישן 2600 (דרך Google Voice).'),
        numberField('חלקים שנשלחים מיד', 'partsAtOnce', 1, 32, 'השאר ב"המשך". בבוט הישן: כולם (32).'),
        numberField('הכי הרבה חלקים', 'maxParts', 2, 32, 'ארוך יותר: לא נשלח כלל, אף פעם לא רשימה חלקית.'),
        numberField('"המשך" עובד (שעות)', 'keepHours', 1, 48, 'בבוט הישן: שעתיים.'),
        numberField('זוכר את הרשימה (דקות)', 'contextMinutes', 5, 1440, 'לשאלות המשך ("ומה איתם בערב?"). בבוט הישן: 30.'),
        numberField('"נוכחות נמוכה": מתחת ל־%', 'lowPercent', 1, 100, 'כשלא נאמר מספר. כמו הקו הירוק במערכת: 70.'),
        numberField('"נוכחות גבוהה": מעל %', 'highPercent', 1, 100, 'כשלא נאמר מספר. כמו משפט העידוד הגבוה: 85.')),
      field('כינויי סדרים', savedText(r.sederAliases, v => put({ sederAliases: v }), { rows: 5, maxlength: 2000, label: 'כינויי סדרים' }), { hint: 'בכל שורה: כינוי = שם הסדר במערכת. "חסידות" לבד הוא תמיד שני סדרי החסידות.' }),
      texts(['partMarker', 'notFinal', 'dayNotFinal', 'notStarted', 'cancelled', 'noRegistration', 'emptyList', 'tooLong', 'allSent', 'uncertain', 'noSaved', 'badPart'])),
    section('אישורים ופעולות אחרונות', 'כל שינוי באישור קיים (עדכון, ביטול, החזרה) מתבצע רק בקוד, דרך אותם נתיבים של המערכת. אישור ליום שלם: מהסדר הראשון עד האחרון של אותו יום בשבוע.',
      types(['approvals', 'recent']),
      switchRow('אזהרה על אישור חופף', 'בפרטי האישור שנשלחים עם הקוד: אישור קיים שחופף לטווח, עם המספר שלו', r.overlapWarning, v => put({ overlapWarning: v })),
      switchRow('לא לתת אישור שכבר מכוסה', 'כשאישור קיים מכסה את כל הבקשה, הבוט אומר זאת ולא מציע אישור נוסף (כמו בבוט הישן)', r.skipCovered, v => put({ skipCovered: v })),
      el('div', { class: 'form-grid bt-report-grid' }, numberField('"האישורים שנתנו": כמה, כשלא נאמר', 'recentCount', 1, 20, 'בבוט הישן: 5.')),
      texts(['covered', 'overlap'])),
  ];
}

// ===== round 11 P4: e-mail from the staff channel (settings staff.mail; the defaults are the old bot's, see public/bot-shared.mjs) =====
async function staffMailSection(state, save) {
  const m = () => state.cfg.staff.mail;
  const put = patch => save({ mail: patch });
  const users = state.data.staffUsers ?? [];
  let accounts = [];
  try { accounts = (await api('GET', '/api/mail/accounts')).accounts ?? []; } catch { /* בלי תיבת מייל מחוברת: רק השמות שבהגדרות */ }
  const keys = [...new Set([...accounts.map(a => a.key), m().account, ...m().accounts, STAFF_MAIL_DEFAULT.account])];
  const accLabel = k => accounts.find(a => a.key === k)?.address ?? k;
  /** buttons of one choice; the chosen one is pressed */
  const seg = (options, value, onPick, label) => {
    const wrap = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': label });
    for (const [k, text, hint] of options) {
      const b = el('button', { type: 'button', 'aria-pressed': String(value === k), title: hint ?? '' }, text);
      b.addEventListener('click', async () => { if (b.getAttribute('aria-pressed') === 'true') return; if (await onPick(k)) for (const x of wrap.children) x.setAttribute('aria-pressed', String(x === b)); });
      wrap.append(b);
    }
    return wrap;
  };
  /** chips that toggle one by one (each saves at once), optionally with "בחירת הכל" and "ניקוי" */
  const chips = (options, on, onSave, label, { bulk = false } = {}) => {
    let chosen = new Set(on);
    const row = el('div', { class: 'chips bt-mail-chips', role: 'group', 'aria-label': label });
    const draw = () => { for (const b of row.querySelectorAll('[data-k]')) b.setAttribute('aria-pressed', String(chosen.has(b.dataset.k))); };
    const commit = async next => { const prev = chosen; chosen = next; draw(); if (!(await onSave([...next]))) { chosen = prev; draw(); } };
    for (const [k, text, hint] of options) {
      const b = el('button', { type: 'button', class: 'chip chip-sm', 'data-k': k, title: hint ?? '' }, text);
      b.addEventListener('click', () => { const next = new Set(chosen); if (next.has(k)) next.delete(k); else next.add(k); commit(next); });
      row.append(b);
    }
    draw();
    return bulk ? el('div', { class: 'bt-stack-sm' }, row, el('div', { class: 'bt-save-bar' },
      button('בחירת הכל', () => commit(new Set(options.map(o => o[0]))), { variant: 'quiet', size: 'sm' }), button('ניקוי', () => commit(new Set()), { variant: 'quiet', size: 'sm' }))) : row;
  };
  /** who may read / send: by the permission, or only the chosen staff members (who still need the permission) */
  const whoPick = (key, perm) => {
    const w = m()[key];
    const label = key === 'readers' ? 'מי קורא' : 'מי שולח';
    const list = users.length ? chips(users.map(u => [u.id, u.name]), w.users, v => put({ [key]: { mode: 'list', users: v } }), label, { bulk: true })
      : el('p', { class: 'muted small' }, 'אין אנשי צוות עם מספר טלפון.');
    const box = el('div', { class: 'bt-mail-who', hidden: w.mode !== 'list' }, list);
    return el('div', { class: 'bt-stack-sm' }, seg([['perm', `כל מי שיש לו ${perm}`], ['list', 'רק מי שנבחר כאן']], w.mode, async k => { const ok = await put({ [key]: { mode: k } }); if (ok) box.hidden = k !== 'list'; return ok; }, label), box);
  };
  const num = (key, min, max, label) => {
    const x = input({ type: 'number', min, max, value: m()[key], inputmode: 'numeric', class: 'input bt-num', 'aria-label': label });
    x.addEventListener('change', () => { const n = Number(x.value); if (Number.isInteger(n) && n >= min && n <= max) put({ [key]: n }); else { x.value = m()[key]; toast(`מספר בין ${min} ל־${max}`, { kind: 'error' }); } });
    return x;
  };
  /** the fields ({בחור}, {הורה}...): a name and what fills it per family; saved together */
  const fieldsEditor = () => {
    const rows = el('div', { class: 'bt-mail-fields' });
    const bar = el('div', { class: 'bt-save-bar', hidden: true });
    const read = () => [...rows.children].map(r => ({ token: r.querySelector('input').value.trim().replace(/^\{|\}$/g, ''), value: r.querySelector('select').value })).filter(f => f.token);
    const changed = () => { bar.hidden = JSON.stringify(read()) === JSON.stringify(m().fields); };
    const line = (f = { token: '', value: 'student' }) => {
      const name = input({ value: f.token, maxlength: 20, placeholder: 'שם השדה', 'aria-label': 'שם השדה', class: 'input bt-mail-token' });
      const what = select(MAIL_FIELD_VALUES, { value: f.value, 'aria-label': 'ממולא ב' });
      const r = el('div', { class: 'bt-mail-field' }, el('span', { class: 'bt-mail-brace' }, '{'), name, el('span', { class: 'bt-mail-brace' }, '}'), el('span', { class: 'muted' }, '='), what,
        button('', () => { r.remove(); changed(); }, { variant: 'quiet', size: 'sm', iconName: 'trash', ariaLabel: 'הסרת השדה' }));
      name.addEventListener('input', changed);
      what.addEventListener('change', changed);
      return r;
    };
    const draw = () => rows.replaceChildren(...m().fields.map(f => line(f)));
    draw();
    bar.append(button('שמירה', async () => { if (await put({ fields: read() })) { draw(); bar.hidden = true; } }, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' }),
      button('ביטול', () => { draw(); bar.hidden = true; }, { variant: 'quiet', size: 'sm' }));
    return el('div', { class: 'bt-stack-sm' }, rows, el('div', {}, button('שדה נוסף', () => { if (rows.children.length < 10) { rows.append(line()); changed(); } }, { variant: 'secondary', size: 'sm', iconName: 'plus' })), bar);
  };
  const t = m().texts;
  return section('מייל מהבוט', 'חיפוש וקריאה בתיבת ההנהלה, ומייל למשפחות, מענה בשרשור או לכתובת. כל מייל נשלח רק אחרי שאיש הצוות משיב בקוד, וכל אחד רק לפי ההרשאות שלו במערכת. ברירות המחדל הן של הבוט הישן.',
    switchRow('מייל בבוט', 'אותו מתג כמו הנושא "תיבת המייל של ההנהלה" למעלה. כבוי: הבוט לא קורא ולא שולח מיילים.', state.cfg.staff.topics.mail, v => save({ topics: { mail: v } }).then(ok => { if (ok) ctx.softReload?.(); return ok; }), { strong: true }),
    switchRow('שליחת מייל', 'כבוי: רק חיפוש וקריאה.', m().send, v => put({ send: v })),
    field('מי קורא ומחפש', whoPick('readers', 'הרשאת "צפייה במייל"')),
    field('מי שולח', whoPick('senders', 'הרשאת "שליחת מייל"')),
    field('איש צוות שמוגבל לקבוצות או לכיתות', seg([['scope', 'רק המשפחות של התלמידים שלו'], ['all', 'כל התיבה']], m().scope, k => put({ scope: k }), 'היקף'),
      { hint: 'כמו בבוט הישן: רב שיעור רואה רק את ההתכתבות עם משפחות התלמידים שלו, ועונה או כותב רק להן. מייל למשפחות תמיד רק לתלמידים שמותר לו לראות.' }),
    field('מה אפשר לשלוח', chips(MAIL_KINDS, Object.entries(m().kinds).filter(([, v]) => v).map(([k]) => k), v => put({ kinds: Object.fromEntries(MAIL_KINDS.map(([k]) => [k, v.includes(k)])) }), 'מה אפשר לשלוח'),
      { hint: MAIL_KINDS.map(([, l, h]) => `${l}: ${h}`).join('. ') }),
    field('כתובת שנכתבה בהודעה', seg([['readers', 'רק מי שקורא את התיבה'], ['senders', 'כל מי ששולח']], m().addressWho, k => put({ addressWho: k }), 'כתובת שנכתבה בהודעה'),
      { hint: 'בבוט הישן: רק מי שקורא את התיבה. מענה בשרשור תמיד דורש קריאה.' }),
    field('"להורים" בלי לומר למי', seg(MAIL_FAMILY, m().defaultFamily, k => put({ defaultFamily: k }), 'ברירת מחדל למשפחה'), { hint: 'כשאיש הצוות לא אמר אבא, אמא או הבחור. בבוט הישן: שני ההורים.' }),
    field('שולחים מהתיבה', seg(keys.map(k => [k, accLabel(k)]), m().account, k => put({ account: k }), 'שולחים מהתיבה'), { hint: 'מייל חדש יוצא מהתיבה הזו. מענה יוצא מהתיבה של השרשור.' }),
    field('תיבות שהבוט משתמש בהן', chips(keys.map(k => [k, accLabel(k)]), m().accounts, v => put({ accounts: v }), 'תיבות'), { hint: 'אף אחת לא מסומנת: כל התיבות המחוברות.' }),
    el('details', { class: 'bt-more' }, el('summary', {}, 'מגבלות, נוסחים ושדות משתנים'),
      el('div', { class: 'bt-stack' },
        el('div', { class: 'form-grid' },
          field('תלמידים במייל אחד למשפחות', num('maxStudents', 1, 200, 'תלמידים במייל אחד'), { hint: 'בבוט הישן: 60' }),
          field('כתובות שנכתבו בהודעה', num('maxAddresses', 1, 20, 'כתובות'), { hint: 'בבוט הישן: 5' }),
          field('אורך המייל (תווים)', num('maxBody', 100, 20000, 'אורך המייל'), { hint: 'בלי החתימה. בבוט הישן: 1200' }),
          field('שרשורים בעמוד חיפוש', num('pageSize', 5, 50, 'שרשורים בעמוד'), { hint: 'בבוט הישן: 10' }),
          field('תווים בכל קריאת שרשור', num('readChars', 1000, 30000, 'תווים בקריאה'), { hint: 'בבוט הישן: 6000' })),
        field('נושא כשלא נאמר', savedText(m().subject, v => put({ subject: v }), { rows: 1, maxlength: 120, label: 'נושא כשלא נאמר' })),
        field('חתימה בסוף כל מייל', savedText(m().signature, v => put({ signature: v }), { rows: 3, maxlength: 600, label: 'חתימה', placeholder: 'ריק: בלי חתימה' }), { hint: 'מוצגת גם בשאלת הקוד.' }),
        field('שדות משתנים (רק במייל למשפחות)', fieldsEditor(), { hint: 'במייל לכמה משפחות הבוט כותב נוסח אחד, והמערכת ממלאת את השדות לכל משפחה. בבוט הישן: {בחור} ו־{הורה}.' }),
        el('div', { class: 'bt-texts' }, Object.entries(STAFF_MAIL_TEXTS).map(([k, [label]]) => field(`${label} (בשאלת הקוד)`, savedText(t[k], v => put({ texts: { [k]: v } }), { rows: 1, maxlength: 600, label })))))));
}
