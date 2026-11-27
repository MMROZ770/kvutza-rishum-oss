// מסך הבוט ← הודעות אוטומטיות: לפי שעה וימים בשבוע, או פעם אחת, לכל מי שיש לו גישה לבוט, למי שמתאים לסינון, או לאנשי צוות.
// חלוניות פתוחות גם מהכתובת: ?new=1 · ?edit=<id> · ?runs=<id>
import { el, api, load, icon, button, field, input, textarea, dialog, toast, confirmDialog, emptyState, hebrewDateTime, hebrewDatePicker, todayIso } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param } from '../nav.mjs';
import { filterLine } from './bot.mjs';
import { DAY_LETTER, CHANNEL_LABEL } from '../bot-shared.mjs';

const withParam = (key, value, open) => { setParams({ [key]: value }, { push: true }); const d = open(); Promise.resolve(d).then(x => x?.root?.addEventListener('close', () => setParams({ [key]: null }))); return d; };
const AUD = { access: 'כל מי שיש לו גישה לבוט', filter: 'לפי סינון', staff: 'אנשי צוות' };
const STATUS = { waiting: 'ממתין', sending: 'נשלח עכשיו', sent: 'נשלח', failed: 'נכשל', cancelled: 'בוטל', test: 'בבדיקה (לא נשלח)' };
const STATUS_TONE = { sent: 'pill-present', waiting: 'pill-late', sending: 'pill-late', failed: 'pill-absent', test: 'pill-none', cancelled: 'pill-none' };

export default async function schedulesTab(state) {
  const data = await load('/api/bot/schedules');
  const reload = () => ctx.softReload?.();
  const card = s => {
    const toggle = el('input', { type: 'checkbox', role: 'switch', class: 'bt-switch', checked: s.enabled, 'aria-label': `${s.title}: פעילה` });
    toggle.addEventListener('change', async () => {
      toggle.disabled = true;
      try { await api('POST', '/api/bot/schedules/save', { ...s, enabled: toggle.checked }); toast(toggle.checked ? 'ההודעה פעילה' : 'ההודעה הושהתה'); reload(); }
      catch (e) { toggle.checked = !toggle.checked; toast(e.message, { kind: 'error' }); }
      toggle.disabled = false;
    });
    const audience = s.audience.kind === 'staff' ? `${s.audience.userIds.length} אנשי צוות` : s.audience.kind === 'filter' ? `לפי סינון${s.audience.includeNoAccess ? ' (גם בלי גישה לבוט)' : ''}` : AUD.access;
    return el('article', { class: `card bt-sched${s.enabled ? '' : ' bt-sched-off'}` },
      el('header', { class: 'bt-sched-head' }, el('div', {}, el('h3', {}, s.title), el('p', { class: 'muted small' }, icon('clock', { size: 14 }), ` ${s.scheduleText} · `, icon('users', { size: 14 }), ` ${audience}`)), toggle),
      el('p', { class: 'bt-sched-body', dir: 'auto' }, s.body),
      el('p', { class: 'muted small' }, s.enabled && s.nextRun ? `הפעם הבאה: ${hebrewDateTime(s.nextRun)}` : s.enabled ? 'אין מועד נוסף' : 'מושהית',
        s.last ? ` · אחרונה: ${hebrewDateTime(s.last.at)}, ${s.last.matched} התאימו, ${s.last.queued} ${s.last.live ? 'נשלחו' : 'למספרי בדיקה'}` : ''),
      el('div', { class: 'toolbar' },
        button('עריכה', () => withParam('edit', s.id, () => editor(state, s)), { size: 'sm', iconName: 'edit' }),
        button('שליחה עכשיו', async () => {
          const pv = await api('POST', '/api/bot/schedules/preview', { id: s.id }).catch(() => null);
          const ok = await confirmDialog({ title: `שליחה עכשיו: ${s.title}`, confirmLabel: 'לשלוח',
            message: pv ? (pv.live ? `ההודעה תישלח עכשיו ל־${pv.count} נמענים.` : `הערוץ עדיין בבדיקה: ההודעה תישלח רק ל־${pv.testCount} מספרי בדיקה מתוך ${pv.count} שמתאימים, והשאר יירשמו "בבדיקה".`) : 'לשלוח עכשיו?' });
          if (!ok) return;
          try { const r = await api('POST', '/api/bot/schedules/run', { id: s.id }); toast(r.live ? `נשלחה ל־${r.queued} נמענים` : `בבדיקה: ${r.queued} מספרי בדיקה קיבלו, ${r.matched - r.queued} נרשמו בלבד`); reload(); }
          catch (e) { toast(e.message, { kind: 'error' }); }
        }, { size: 'sm', iconName: 'send' }),
        button('מה נשלח', () => withParam('runs', s.id, () => runsDialog(s)), { size: 'sm', iconName: 'history', variant: 'quiet' }),
        button('מחיקה', async () => {
          if (!(await confirmDialog({ title: 'מחיקת הודעה אוטומטית', message: `למחוק את "${s.title}"? מה שממתין ממנה בתור יבוטל.`, confirmLabel: 'מחיקה', danger: true }))) return;
          try { await api('POST', '/api/bot/schedules/delete', { id: s.id }); toast('נמחקה'); reload(); } catch (e) { toast(e.message, { kind: 'error' }); }
        }, { size: 'sm', iconName: 'trash', variant: 'quiet' })));
  };
  const node = el('div', { class: 'bt-stack' },
    data.paused ? el('div', { class: 'notice', role: 'status' }, icon('pause', { size: 18 }), 'ההודעות האוטומטיות כבויות לכל המערכת (ניהול ← חיבורים ← יכולות המערכת). שום הודעה לא נשלחת.') : null,
    el('div', { class: 'bt-sched-top' }, el('p', { class: 'muted' }, 'בשבת וביום טוב לא נשלח דבר: מה שהגיע זמנו נשלח בצאת השבת. לפני עלייה לאוויר של הערוץ, ההודעה נשלחת רק למספרי הבדיקה.'),
      button('הודעה חדשה', () => withParam('new', '1', () => editor(state, null)), { variant: 'primary', iconName: 'plus' })),
    data.schedules.length ? el('div', { class: 'bt-sched-list' }, data.schedules.map(card))
      : el('div', { class: 'card' }, emptyState('clock', 'עוד אין הודעות אוטומטיות', 'למשל: סיכום נוכחות שבועי במוצאי שבת לכל מי שיש לו גישה, או תזכורת לכל מי שהנוכחות שלו השבוע מתחת ל־50%.',
        button('הודעה חדשה', () => withParam('new', '1', () => editor(state, null)), { variant: 'primary', iconName: 'plus' }))));
  if (!ctx.refreshing) {
    const fromUrl = (key, open) => setTimeout(() => Promise.resolve(open()).then(d => d?.root?.addEventListener('close', () => setParams({ [key]: null }))), 0);
    if (param('new') === '1') fromUrl('new', () => editor(state, null));
    const edit = data.schedules.find(s => String(s.id) === param('edit'));
    if (edit) fromUrl('edit', () => editor(state, edit));
    const runs = data.schedules.find(s => String(s.id) === param('runs'));
    if (runs) fromUrl('runs', () => runsDialog(runs));
  }
  return node;
}

/** חלונית יצירה / עריכה, עם תצוגה מקדימה של הנמענים והנוסח */
async function editor(state, s) {
  const v = s ? structuredClone({ title: s.title, body: s.body, schedule: s.schedule, audience: s.audience, enabled: s.enabled }) : { title: '', body: '', schedule: { every: 'weekly', days: [0], times: ['20:30'] }, audience: { kind: 'access' }, enabled: true };
  const title = input({ value: v.title, maxlength: 120, placeholder: 'למשל: סיכום שבועי', 'aria-label': 'כותרת' });
  const body = textarea({ rows: 5, maxlength: 1500, value: v.body, dir: 'auto', 'aria-label': 'נוסח ההודעה', placeholder: '{פתיחה}\nהנוכחות שלך בשבוע האחרון: {נוכחות_שבוע}.' });
  const chars = el('span', { class: 'muted small' });
  const countChars = () => { chars.textContent = `${body.value.length} תווים`; };
  body.addEventListener('input', countChars); countChars();
  const insert = text => { const a = body.selectionStart ?? body.value.length, b = body.selectionEnd ?? a; body.value = body.value.slice(0, a) + text + body.value.slice(b); body.focus(); body.selectionStart = body.selectionEnd = a + text.length; countChars(); };
  const holders = el('div', { class: 'chips bt-holders', role: 'group', 'aria-label': 'ממלאי מקום' }, state.data.options.placeholders.map(([k, label]) => el('button', { type: 'button', class: 'chip chip-sm', title: label, onclick: () => insert(k) }, k)));

  // מתי
  const whenHost = el('div', { class: 'bt-stack-sm' });
  const drawWhen = () => {
    const sch = v.schedule;
    const everySeg = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': 'תדירות' }, [['daily', 'בימים קבועים'], ['weekly', 'פעם בשבוע'], ['once', 'פעם אחת']].map(([k, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(sch.every === k), onclick: () => { v.schedule = k === 'once' ? { every: 'once', date: todayIso(), times: sch.times?.slice(0, 1) ?? ['10:00'] } : { every: k, days: k === 'weekly' ? [sch.days?.[0] ?? 0] : sch.days?.length ? sch.days : [0, 1, 2, 3, 4], times: sch.times?.length ? sch.times.slice(0, k === 'weekly' ? 1 : 6) : ['21:00'] }; drawWhen(); } }, label)));
    const days = sch.every === 'once' ? null : el('div', { class: 'bt-days' },
      el('div', { class: 'chips', role: 'group', 'aria-label': 'ימים' }, DAY_LETTER.map((d, i) => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String((sch.days ?? []).includes(i)),
        onclick: () => { const set = new Set(sch.days ?? []); if (sch.every === 'weekly') { sch.days = [i]; } else { if (set.has(i)) set.delete(i); else set.add(i); sch.days = [...set].sort(); } drawWhen(); } }, d))),
      sch.every === 'daily' ? el('div', { class: 'bt-mini-actions' }, el('button', { type: 'button', class: 'link-btn', onclick: () => { sch.days = [0, 1, 2, 3, 4, 5, 6]; drawWhen(); } }, 'בחירת הכל'),
        el('button', { type: 'button', class: 'link-btn', onclick: () => { sch.days = []; drawWhen(); } }, 'ניקוי')) : null);
    const times = el('div', { class: 'bt-times' }, (sch.times ?? ['21:00']).map((t, i) => {
      const x = input({ type: 'time', value: t, class: 'input bt-time', 'aria-label': `שעה ${i + 1}` });
      x.addEventListener('change', () => { if (x.value) sch.times[i] = x.value; });
      return el('span', { class: 'bt-time-wrap' }, x, sch.every === 'daily' && sch.times.length > 1 ? el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת שעה', onclick: () => { sch.times.splice(i, 1); drawWhen(); } }, icon('x', { size: 16 })) : null);
    }), sch.every === 'daily' && (sch.times ?? []).length < 6 ? el('button', { type: 'button', class: 'link-btn', onclick: () => { sch.times = [...(sch.times ?? []), '08:00']; drawWhen(); } }, '+ עוד שעה') : null);
    const date = sch.every === 'once' ? hebrewDatePicker({ value: sch.date ?? todayIso(), min: todayIso(), label: 'תאריך', onChange: d => { sch.date = d; } }) : null;
    whenHost.replaceChildren(...[everySeg, days, date, times].filter(Boolean));
  };
  drawWhen();

  // למי
  const audHost = el('div', { class: 'bt-stack-sm' });
  const drawAud = async () => {
    const a = v.audience;
    const seg = el('div', { class: 'segmented bt-seg', role: 'group', 'aria-label': 'קהל' }, Object.entries(AUD).map(([k, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(a.kind === k), onclick: () => { v.audience = { kind: k, filter: k === 'filter' ? a.filter ?? null : null, userIds: k === 'staff' ? a.userIds ?? [] : [], includeNoAccess: false }; drawAud(); } }, label)));
    const extra = [];
    if (a.kind === 'filter') {
      extra.push(await filterLine(a.filter, 'מי מקבל (נבדק מחדש בכל שליחה)', f => { a.filter = f; drawAud(); return true; }));
      const inc = el('input', { type: 'checkbox', checked: !!a.includeNoAccess });
      inc.addEventListener('change', () => { a.includeNoAccess = inc.checked; });
      extra.push(el('label', { class: 'check' }, inc, 'גם לתלמידים שאין להם גישה לבוט'));
    }
    if (a.kind === 'staff') {
      const users = state.data.staffUsers;
      const boxes = users.map(u => { const b = el('input', { type: 'checkbox', checked: (a.userIds ?? []).includes(u.id) }); b.addEventListener('change', () => { a.userIds = users.filter((x, i) => boxes[i].checked).map(x => x.id); }); return b; });
      extra.push(users.length ? el('div', { class: 'bt-pick' }, el('div', { class: 'bt-mini-actions' }, el('button', { type: 'button', class: 'link-btn', onclick: () => { boxes.forEach(b => { b.checked = true; }); a.userIds = users.map(u => u.id); } }, 'בחירת הכל'),
        el('button', { type: 'button', class: 'link-btn', onclick: () => { boxes.forEach(b => { b.checked = false; }); a.userIds = []; } }, 'ניקוי')),
      users.map((u, i) => el('label', { class: 'check' }, boxes[i], `${u.name} · `, el('span', { class: 'ltr', dir: 'ltr' }, u.phone)))) : el('p', { class: 'muted' }, 'אין אנשי צוות עם מספר טלפון.'));
    }
    audHost.replaceChildren(seg, ...extra);
  };
  await drawAud();

  const out = el('div', { class: 'bt-preview', 'aria-live': 'polite' });
  const collect = () => ({ id: s?.id, title: title.value.trim(), body: body.value.trim(), schedule: v.schedule, audience: v.audience, enabled: v.enabled });
  const preview = async () => {
    const x = collect();
    if (!x.body) { out.replaceChildren(el('p', { class: 'field-error' }, 'חסר נוסח')); return; }
    try {
      const r = await api('POST', '/api/bot/schedules/preview', x);
      out.replaceChildren(el('p', {}, el('strong', {}, `${r.count} נמענים כעת`), ` (${CHANNEL_LABEL[r.channel]}${r.live ? ', באוויר' : `, בבדיקה: רק ${r.testCount} מספרי בדיקה יקבלו`})`,
        r.skipped.noPhone || r.skipped.noAccess || r.skipped.blocked ? el('span', { class: 'muted' }, ` · לא יקבלו: ${[r.skipped.noAccess ? `${r.skipped.noAccess} בלי גישה` : null, r.skipped.noPhone ? `${r.skipped.noPhone} בלי מספר` : null, r.skipped.blocked ? `${r.skipped.blocked} חסומים` : null].filter(Boolean).join(', ')}`) : null),
      r.nextRun ? el('p', { class: 'muted small' }, `${r.scheduleText} · הפעם הבאה: ${hebrewDateTime(r.nextRun)}`) : el('p', { class: 'muted small' }, r.scheduleText),
      ...r.sample.map(x2 => el('div', { class: 'bt-sample' }, el('div', { class: 'muted small' }, `${x2.name} · `, el('span', { class: 'ltr', dir: 'ltr' }, x2.phone)), el('p', { class: 'bt-bubble bt-bubble-bot', dir: 'auto' }, x2.text))));
    } catch (e) { out.replaceChildren(el('p', { class: 'field-error' }, e.message)); }
  };
  const err = el('p', { class: 'field-error', hidden: true, role: 'alert' });
  const d = dialog({ title: s ? `עריכה: ${s.title}` : 'הודעה אוטומטית חדשה', size: 'lg',
    body: el('div', { class: 'bt-stack-sm bt-editor' }, field('כותרת', title),
      field('הנוסח', el('div', { class: 'bt-stack-sm' }, body, el('div', { class: 'bt-body-foot' }, holders, chars)), { hint: 'ממלאי המקום מתמלאים לכל תלמיד בזמן השליחה. לחיצה מוסיפה במקום הסמן.' }),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי'), whenHost),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'למי'), audHost),
      el('div', { class: 'toolbar' }, button('תצוגה מקדימה', preview, { size: 'sm', iconName: 'eye', busyLabel: 'בודק…' })), out, err),
    actions: [button('שמירה', async () => {
      err.hidden = true;
      try { await api('POST', '/api/bot/schedules/save', collect()); toast('ההודעה נשמרה'); d.close(); ctx.softReload?.(); }
      catch (e) { err.textContent = e.message; err.hidden = false; }
    }, { variant: 'primary', busyLabel: 'שומר…' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

function runsDialog(s) {
  const host = el('div', { class: 'bt-stack-sm' }, el('p', { class: 'muted' }, 'טוען…'));
  const d = dialog({ title: `מה נשלח: ${s.title}`, size: 'lg', body: host, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  const draw = async run => {
    try {
      const r = await api('GET', `/api/bot/schedules/runs?id=${s.id}${run ? `&run=${run}` : ''}`);
      if (!r.runs.length) { host.replaceChildren(emptyState('history', 'עוד לא נשלחה', 'אחרי השליחה הראשונה יופיע כאן מי קיבל.')); return; }
      host.replaceChildren(el('div', { class: 'chips', role: 'group', 'aria-label': 'ריצות' }, r.runs.map(x => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(x.id === r.runId), onclick: () => draw(x.id) },
        `${hebrewDateTime(x.at)} · ${x.queued}/${x.matched}${x.manual ? ' · ידנית' : ''}${x.live ? '' : ' · בדיקה'}`))),
      el('ul', { class: 'bt-run-items' }, r.items.map(i => el('li', {}, el('span', {}, i.name ?? '', ' · ', el('span', { class: 'ltr', dir: 'ltr' }, i.phone)), el('span', { class: `pill ${STATUS_TONE[i.status] ?? 'pill-none'}` }, STATUS[i.status] ?? i.status),
        i.error ? el('span', { class: 'field-error small' }, i.error) : null, el('details', {}, el('summary', { class: 'muted small' }, 'הנוסח'), el('p', { class: 'bt-bubble bt-bubble-bot', dir: 'auto' }, i.text))))));
    } catch (e) { host.replaceChildren(el('p', { class: 'field-error' }, e.message)); }
  };
  draw(null);
  return d;
}
