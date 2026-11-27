// ניהול: סקירת מצב המערכת, רשימות ותצוגה, חיבורים ו־AI, יומנים ותקלות.
import { el, api, icon, button, field, input, select, tabs, dialog, confirmDialog, toast, emptyState, skeleton, hebrewDatePicker, hebrewDate, hebrewDateTime, fileSize, ROLES, STATUS, loadPref, savePref, relayedText, decisionText } from '../ui.mjs';
import { exportRows } from '../export.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param, href, go } from '../nav.mjs';

// ===== סקירה =====
export async function overview(body) {
  const s = await api('GET', '/api/system/status');
  const stat = (label, value, note, tone = '') => el('div', { class: `card stat-card ${tone}` }, el('div', { class: 'card-body stat' }, el('span', { class: 'stat-label' }, label), el('span', { class: 'stat-value num' }, String(value)), note ? el('span', { class: 'stat-note' }, note) : null));
  const state = (ok, okText, badText) => el('span', { class: `pill ${ok ? 'pill-present' : 'pill-absent'}` }, icon(ok ? 'check' : 'alert', { size: 14 }), ok ? okText : badText);
  const i = s.integrations ?? {};
  const dbPct = Math.round((s.storage.database / 10_000_000_000) * 100);
  body.append(
    el('div', { class: 'stat-grid' },
      stat('תלמידים פעילים', s.counts.students), stat('משתמשים', s.counts.users), stat('טאבלטים רשומים', s.counts.devices), stat('חיבורים פעילים', s.counts.sessions),
      stat('רישומים ב־24 שעות', s.counts.marks24h, s.lastMarkAt ? `אחרון: ${hebrewDateTime(s.lastMarkAt)}` : 'עדיין אין רישומים'),
      stat('תקלות בשבוע האחרון', s.faults7d.errors + s.faults7d.warns, `${s.faults7d.errors} חמורות · ${s.faults7d.warns} אזהרות`, s.faults7d.errors ? 'tone-absent' : ''),
      stat('הודעות שלא ודאי שנשלחו', s.counts.queuedMessages, s.counts.queuedMessages ? 'כדאי לבדוק ביומן המשלוחים' : 'הכל נשלח', s.counts.queuedMessages ? 'tone-late' : '')),
    el('div', { class: 'grid-2' },
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'חיבורים'), el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: href('/admin/connections') }, 'להגדרות'))), el('div', { class: 'card-body' },
        el('dl', { class: 'facts' },
          el('dt', {}, 'שליחת סמס'), el('dd', {}, state(i.sms?.configured, i.sms?.demo ? 'הדגמה' : 'מחובר', 'לא הוגדר')),
          el('dt', {}, 'סמס נכנס'), el('dd', {}, state(i.sms?.inbox, i.sms?.demo ? 'הדגמה' : 'מחובר', 'לא הוגדר')),
          (i.mail ?? []).map(a => [el('dt', {}, el('span', { class: 'ltr', dir: 'ltr' }, a.address)), el('dd', {}, state(a.connected, 'מחובר', 'לא מחובר'))]),
          el('dt', {}, 'עוזר AI'), el('dd', {}, state(i.ai?.configured, i.ai?.demo ? 'הדגמה' : 'מחובר', 'חסר מפתח API')),
          el('dt', {}, 'סמס להורים'), el('dd', {}, s.parentSmsEnabled ? 'פעיל' : 'כבוי (עדיין לא זמין)')))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'אחסון וגרסה')), el('div', { class: 'card-body' },
        el('dl', { class: 'facts' }, el('dt', {}, 'מסד הנתונים'), el('dd', {}, `${fileSize(s.storage.database)} מתוך 10GB (${dbPct}%)`),
          el('dt', {}, 'תמונות'), el('dd', {}, fileSize(s.storage.photos)), el('dt', {}, 'מסמכים'), el('dd', {}, fileSize(s.storage.documents)),
          (s.storage.largest ?? []).length ? [el('dt', {}, 'הטבלאות הגדולות'), el('dd', {}, el('details', {}, el('summary', { style: { cursor: 'pointer' } }, 'פירוט'), el('ul', { class: 'plain-list' }, s.storage.largest.map(t => el('li', {}, el('span', { class: 'ltr', dir: 'ltr' }, t.name), ` · ${fileSize(t.bytes)}`)))))] : null,
          el('dt', {}, 'גרסה'), el('dd', { class: 'ltr', dir: 'ltr' }, s.version), s.releasedAt ? [el('dt', {}, 'עודכנה'), el('dd', {}, hebrewDateTime(s.releasedAt))] : null)))),
    el('div', { class: 'toolbar' }, el('a', { class: 'btn btn-secondary', href: href('/admin/logs', { type: 'faults' }) }, icon('alert'), 'רשימת התקלות'), el('a', { class: 'btn btn-secondary', href: href('/admin/logs', { type: 'audit' }) }, icon('history'), 'יומן הפעולות')));
}

// ===== רשימות ותצוגה =====
export async function lists(body) {
  const s = await api('GET', '/api/settings');
  const numbers = await (await import('./student-records.mjs')).prefixCard().catch(() => null);      // המספר המזהה: קידומת לכל ישיבה
  const rows = s.dorms.map(d => ({ ...d }));
  const host = el('div', { class: 'list-editor' });
  const draw = () => host.replaceChildren(...[...rows.map((d, i) => el('div', { class: 'list-row' },
    input({ value: d.name, maxlength: 80, 'aria-label': `שם פנימייה ${i + 1}`, disabled: !s.canLists, oninput: e => { d.name = e.target.value; } }),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: d.is_active !== false, disabled: !s.canLists, onchange: e => { d.is_active = e.target.checked; } }), 'פעילה'))),
    rows.length ? null : el('p', { class: 'muted' }, 'עדיין לא הוגדרו פנימיות.')].filter(Boolean));
  draw();
  const parentSms = el('input', { type: 'checkbox', checked: s.parentSmsEnabled, disabled: !s.canEdit });
  // רשימות הבחירה של מעקב המכשירים: שורה לכל ערך
  let smartCard = null;
  const sl = await api('GET', '/api/smart/lists').catch(() => null);
  if (sl) {
    const area = (value, label, rows) => { const t = el('textarea', { class: 'input', rows, 'aria-label': label, disabled: !sl.canEdit }); t.value = value.join('\n'); return t; };
    const kinds = area(sl.filterKinds, 'סוגי חסימה', 4), companies = area(sl.companies, 'חברות', 5), models = area(sl.models, 'דגמים נוספים', 8);
    const linesOf = t => t.value.split('\n').map(x => x.trim()).filter(Boolean);
    smartCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מכשירים חכמים: רשימות')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'ערך אחד בכל שורה. בשדה "דגם" במעקב אפשר להקליד כל דגם; הרשימה רק משלימה תוך כדי הקלדה. במערכת כבר כלולים יותר מ־250 דגמים נפוצים, ודגם שהוזן לתלמיד מופיע מאז ברשימה. כאן מוסיפים דגמים נוספים.'),
      el('div', { class: 'form-grid' }, field('סוגי חסימה', kinds), field('חברות', companies), field('דגמים נוספים', models)),
      sl.canEdit ? el('div', { class: 'form-actions' }, button('שמירה', async () => {
        try { await api('POST', '/api/smart/lists', { filterKinds: linesOf(kinds), companies: linesOf(companies), models: linesOf(models) }); toast('הרשימות נשמרו'); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary' })) : null));
  }
  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'פנימיות')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'הרשימה מופיעה בשדה "שיבוץ פנימייה" בכרטיס התלמיד. פנימייה שאינה פעילה לא מוצעת לשיבוץ חדש, אבל נשארת אצל מי שכבר שובץ בה.'),
      host,
      s.canLists ? el('div', { class: 'form-actions' }, button('הוספת פנימייה', () => { rows.push({ id: null, name: '', is_active: true }); draw(); host.querySelector('.list-row:last-child input')?.focus(); }, { iconName: 'plus' }),
        button('שמירה', async () => { try { await api('POST', '/api/dorms/save', { dorms: rows.filter(d => d.name.trim()) }); toast('הרשימה נשמרה'); go('/admin/lists'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'primary' })) : null)),
    smartCard,
    numbers,
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הודעות')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('label', { class: 'check' }, parentSms, 'אפשר לשלוח סמס להורים'),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'כשההגדרה כבויה, העמודה "סמס להורים" במסך השליחה אפורה, והשרת לא שולח סמס להורים גם אם התבקש.'),
      s.canEdit ? el('div', { class: 'form-actions' }, button('שמירה', async () => { try { await api('POST', '/api/settings/save', { parentSmsEnabled: parentSms.checked }); toast('נשמר'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'primary' })) : null)),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'התאמה אישית של התצוגה')), el('div', { class: 'card-body' },
      el('p', { style: { marginTop: 0 } }, 'כל משתמש מתאים לעצמו את התצוגה: סוג התצוגה במסד התלמידים, גודל האריחים, העמודות, מספר כרטיסי הימים בשורה, גודל הכרטיסים ברישום ועוד. ההתאמות נשמרות לכל משתמש בנפרד ועוברות איתו בין מכשירים.'),
      el('p', { class: 'muted', style: { marginBottom: 0 } }, 'מי שמורשה לכך (ההרשאה "קביעת תצוגת ברירת מחדל לכולם") רואה בכל מסך את האפשרות לקבוע את התצוגה הנוכחית כברירת מחדל לכל המשתמשים. משתמש שכבר בחר תצוגה משלו נשאר איתה.'))));
}

// ===== חיבורים ו־AI =====
export async function connections(body) {
  const [status, ai, sync, clients, mcp] = await Promise.all([api('GET', '/api/system/status'), api('GET', '/api/ai/status'), api('GET', '/api/sync/status').catch(() => null),
    api('GET', '/api/integrations/clients').catch(() => null), api('GET', '/api/mcp/connections').catch(() => null)]);
  const i = status.integrations ?? {};
  const enabled = el('input', { type: 'checkbox', checked: ai.enabled !== false });
  const model = select(Object.entries(ai.models), { value: ai.model });
  const effort = select([['low', 'מהיר (פחות עיון)'], ['medium', 'מאוזן (מומלץ)'], ['high', 'יסודי (איטי ויקר יותר)']], { value: ai.effort ?? 'medium' });
  // אישור לפני פעולות כתיבה (ברירת מחדל), ומידע רגיש מטופסי הקבלה לעוזר ולחיבורים
  const confirmWrites = el('input', { type: 'checkbox', checked: ai.confirmWrites !== false });
  const aiSensitive = el('input', { type: 'checkbox', checked: ai.aiSensitive !== false });
  const confirmWarn = el('p', { class: 'notice', hidden: ai.confirmWrites !== false, role: 'status' }, icon('alert'),
    el('span', {}, 'כשהאישור כבוי, פעולה שהעוזר מציע (שליחת הודעה, עדכון תיק, החלטה, אישור היעדרות…) מתבצעת מיד, בלי כרטיס, בהרשאות של המשתמש ששאל, ונרשמת בהיסטוריה. פעולות רגישות דורשות אישור תמיד: סימון Accepted במשרד הגשמי, מחיקת מועמד, מיזוג תיקים, פרסום או מחיקה של טופס, ושינוי הגדרות.'));
  confirmWrites.addEventListener('change', () => { confirmWarn.hidden = confirmWrites.checked; });
  const line = (label, ok, text) => [el('dt', {}, label), el('dd', {}, el('span', { class: `pill ${ok ? 'pill-present' : 'pill-absent'}` }, text))];

  // ===== סנכרון מדעתא =====
  let syncCard = null;
  if (sync) {
    const on = el('input', { type: 'checkbox', checked: sync.settings.enabled !== false });
    const every = input({ type: 'number', min: 2, max: 120, value: sync.settings.everyMinutes, inputmode: 'numeric' });
    const full = input({ type: 'number', min: 1, max: 48, value: sync.settings.fullEveryHours, inputmode: 'numeric' });
    const what = r => (r.ok === false ? `נכשל: ${r.error ?? ''}` : r.ok == null ? 'רץ עכשיו…' : r.summary?.changed
      ? `${r.summary.changed.students} תלמידים עודכנו · ${r.summary.changed.approvals} אישורים · ${r.summary.marks} רישומי נוכחות${r.summary.changed.cleared ? ` · ${r.summary.changed.cleared} נוקו` : ''}` : 'הושלם');
    syncCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'סנכרון מדעתא')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'כל עוד הרישום נעשה גם בדעתא, המערכת מושכת ממנה נתונים באופן אוטומטי (קריאה בלבד). מה שלא השתנה בדעתא לא נכתב שוב, ועריכה שנעשתה במערכת הזו לא נדרסת. תמונות חדשות מיובאות בנפרד.'),
      el('dl', { class: 'facts' }, line('חיבור לדעתא', sync.configured, sync.configured ? 'מוגדר' : 'לא הוגדר בשרת'),
        [el('dt', {}, 'סנכרון מוצלח אחרון'), el('dd', {}, sync.lastOk ? hebrewDateTime(sync.lastOk) : '—')]),
      el('label', { class: 'check' }, on, 'סנכרון אוטומטי פעיל'),
      el('div', { class: 'form-grid' }, field('כל כמה דקות', every, { hint: 'תלמידים, אישורים ונוכחות של שלושת הימים האחרונים' }), field('בדיקה רחבה כל כמה שעות', full, { hint: 'נוכחות של 35 הימים האחרונים (תיקונים מאוחרים)' })),
      el('div', { class: 'form-actions' },
        button('שמירה', async () => { try { await api('POST', '/api/sync/settings', { enabled: on.checked, everyMinutes: Number(every.value), fullEveryHours: Number(full.value) }); toast('ההגדרות נשמרו'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'primary' }),
        sync.configured ? button('סנכרון עכשיו', async () => { try { await api('POST', '/api/sync/run', {}); toast('הסנכרון התחיל. התוצאה תופיע כאן בעוד כדקה.'); setTimeout(() => go('/admin/connections'), 45_000); } catch (err) { toast(err.message, { kind: 'error' }); } }, { iconName: 'refresh' }) : null),
        // ייבוא יום ההשקה: פעם אחת, ביום שבו הטאבלטים עוברים לרשום כאן. הכל מתחילת השנה, ודעתא קובעת כל משבצת.
        sync.configured && ctx.me.role === 'admin' ? button('ייבוא יום ההשקה', async () => {
          const ok = await confirmDialog({ title: 'ייבוא יום ההשקה', message: 'כל הנוכחות מתחילת השנה תיובא מדעתא, ובכל משבצת יקבע מה שרשום בדעתא, גם אם נרשם כאן משהו אחר בתקופת הניסיון. עושים את זה פעם אחת, רגע לפני שמתחילים לרשום במערכת הזו. הייבוא נמשך כמה דקות.', confirmLabel: 'להתחיל בייבוא', danger: true });
          if (!ok) return;
          try { await api('POST', '/api/sync/run', { mode: 'launch' }); toast('הייבוא התחיל. התוצאה תופיע כאן בעוד כמה דקות.', { duration: 9000 }); setTimeout(() => go('/admin/connections'), 90_000); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', iconName: 'download' }) : null,
      sync.runs.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['מתי', 'סוג', 'תוצאה', 'משך'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, sync.runs.map(r => el('tr', {}, el('td', {}, hebrewDateTime(r.startedAt)), el('td', {}, r.mode === 'daily' ? 'רחב' : 'שוטף'),
          el('td', {}, r.ok === false ? el('span', { class: 'pill pill-absent' }, what(r)) : what(r)), el('td', {}, r.summary?.seconds != null ? `${r.summary.seconds} שנ׳` : '')))))) : el('p', { class: 'muted' }, 'עדיין לא רץ סנכרון.')));
  }

  // דעתא יצאה משימוש (אחרי ייבוא ההשקה): במקום ההגדרות והכפתורים מוצג מה יובא ומתי, בלי אפשרות לייבא שוב
  if (sync?.retired) {
    const done = sync.launch ?? {};
    const sum = done.summary ?? {};
    syncCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'דעתא: הייבוא הסתיים')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'notice' }, icon('checkCircle'), 'הייבוא האחרון מדעתא נעשה ביום ההשקה, ומאז המערכת לא קולטת יותר נתונים מדעתא: לא בתזמון, לא ידנית ולא דרך חיבור. כל הרישום והעריכה נעשים כאן.'),
      el('dl', { class: 'facts' },
        [el('dt', {}, 'הייבוא האחרון'), el('dd', {}, done.finishedAt ? hebrewDateTime(done.finishedAt) : '—')],
        [el('dt', {}, 'תלמידים'), el('dd', {}, sum.students != null ? String(sum.students) : '—')],
        [el('dt', {}, 'אישורים'), el('dd', {}, sum.approvals != null ? String(sum.approvals) : '—')],
        [el('dt', {}, 'רישומי נוכחות שעודכנו בייבוא'), el('dd', {}, sum.marks != null ? String(sum.marks) : '—')])));
  }

  // ===== מערכות שקוראות מהמערכת =====
  let clientsCard = null;
  if (clients) {
    const name = input({ maxlength: 60, placeholder: 'למשל: האזור האישי' });
    const boxes = Object.entries(clients.scopes).map(([key, label]) => el('label', { class: 'check' }, el('input', { type: 'checkbox', value: key, checked: key !== 'smart' }), label));
    clientsCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מערכות שקוראות מהמערכת')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'האזור האישי, גיליון הנוכחות והבוט קוראים מכאן את הנתונים ואת חישוב הנוכחות, כך שהמספרים זהים בכל מקום. לכל מערכת מפתח משלה, לקריאה בלבד. מידע פנימי (הערות ומסמכים פנימיים) לא יוצא בממשק הזה.'),
      clients.clients.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['מערכת', 'מה מותר לקרוא', 'נוצר', 'שימוש אחרון', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, clients.clients.map(c => el('tr', { class: c.revoked ? 'row-muted' : '' }, el('th', { scope: 'row' }, c.name), el('td', {}, c.scopes.map(x => clients.scopes[x] ?? x).join(', ')),
          el('td', {}, hebrewDateTime(c.createdAt)), el('td', {}, c.lastUsedAt ? hebrewDateTime(c.lastUsedAt) : 'עוד לא'),
          el('td', {}, c.revoked ? el('span', { class: 'pill pill-none' }, 'בוטל') : button('ביטול המפתח', async () => {
            if (!(await confirmDialog({ title: 'ביטול מפתח', message: `המערכת "${c.name}" תפסיק לקבל נתונים מיד. אפשר ליצור לה מפתח חדש.`, confirmLabel: 'ביטול המפתח', danger: true }))) return;
            try { await api('POST', '/api/integrations/clients/revoke', { id: c.id }); toast('המפתח בוטל'); go('/admin/connections'); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm' }))))))) : el('p', { class: 'muted' }, 'עדיין לא הוגדרו מערכות.'),
      el('div', { class: 'form-grid' }, field('מערכת חדשה', name), field('מה מותר לקרוא', el('div', { style: { display: 'grid', gap: '4px' } }, boxes))),
      el('div', { class: 'form-actions' }, button('יצירת מפתח', async () => {
        try {
          const r = await api('POST', '/api/integrations/clients/create', { name: name.value, scopes: boxes.map(b => b.querySelector('input')).filter(x => x.checked).map(x => x.value) });
          const shown = input({ value: r.token, readonly: true, dir: 'ltr', 'aria-label': 'המפתח החדש' });
          const d = dialog({ title: 'המפתח נוצר', size: 'md', onClose: () => go('/admin/connections'), body: el('div', { style: { display: 'grid', gap: '12px' } },
            el('p', { style: { margin: 0 } }, 'זה המפתח של המערכת החדשה. הוא מוצג עכשיו פעם אחת בלבד: העתק אותו להגדרות של אותה מערכת. במסד נשמר רק גיבוב שלו, ואי אפשר לשחזר אותו.'), shown),
            actions: [button('העתקה', async () => { try { await navigator.clipboard.writeText(r.token); toast('הועתק'); } catch { shown.select(); } }, { variant: 'primary', iconName: 'copy' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { iconName: 'plus' }))));
  }
  // ===== חיבור ל־Claude ול־ChatGPT (MCP) =====
  let mcpCard = null;
  if (mcp) {
    const urlBox = input({ value: mcp.url, readonly: true, dir: 'ltr', 'aria-label': 'כתובת החיבור' });
    const tokenName = input({ maxlength: 60, placeholder: 'למשל: Claude Code במחשב שלי' });
    mcpCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'חיבור ל־Claude ול־ChatGPT')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'אפשר לחבר את המערכת לעוזר AI חיצוני (פרוטוקול MCP). החיבור פועל בשם מי שאישר אותו, עם ההרשאות שלו בלבד, וכל פעולה נרשמת ביומן. בהגדרות החיבור ב־Claude וב־ChatGPT בוחרים לכל פעולה: תמיד מותר, דורש אישור, או חסום.'),
      el('div', { class: 'inline-row', style: { alignItems: 'center' } }, el('div', { style: { flex: '1 1 320px' } }, field('כתובת החיבור', urlBox, { hint: 'מעתיקים את הכתובת הזו למסך "הוספת מחבר" ב־Claude או ב־ChatGPT. אחר כך נפתח כאן מסך אישור.' })),
        button('העתקה', async () => { try { await navigator.clipboard.writeText(mcp.url); toast('הכתובת הועתקה'); } catch { urlBox.select(); } }, { iconName: 'copy' })),
      el('details', {}, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'איך מחברים'),
        el('ol', { class: 'steps-plain' },
          el('li', {}, el('strong', {}, 'Claude: '), 'Settings ← Connectors ← Add custom connector. בשדה הכתובת מדביקים את כתובת החיבור ולוחצים Add, ואז Connect.'),
          el('li', {}, el('strong', {}, 'ChatGPT: '), 'Settings ← Apps & Connectors ← Advanced ← Developer mode, ואז Create. מדביקים את כתובת החיבור, בוחרים OAuth ולוחצים Create.'),
          el('li', {}, 'בשני המקרים נפתחת לשונית של מערכת הרישום עם מסך אישור. אחרי "אישור החיבור" העוזר מחובר.'),
          el('li', {}, 'בהגדרות המחבר בוחרים אילו פעולות מותרות תמיד (מומלץ: פעולות הקריאה) ואילו דורשות אישור בכל פעם (מומלץ: כל מה ששולח הודעה או משנה נתונים).'))),
      mcp.connections.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['מחובר', 'בשם', 'סוג', 'נוצר', 'שימוש אחרון', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, mcp.connections.map(c => el('tr', {}, el('th', { scope: 'row' }, c.client), el('td', {}, c.user), el('td', {}, c.kind === 'personal' ? 'מפתח אישי' : 'אישור במסך'),
          el('td', {}, hebrewDateTime(c.createdAt)), el('td', {}, c.lastUsedAt ? hebrewDateTime(c.lastUsedAt) : 'עוד לא'),
          el('td', {}, button('ניתוק', async () => {
            if (!(await confirmDialog({ title: 'ניתוק חיבור', message: `"${c.client}" יפסיק לקבל גישה למערכת מיד.`, confirmLabel: 'ניתוק', danger: true }))) return;
            try { await api('POST', '/api/mcp/revoke', { id: c.id }); toast('החיבור נותק'); go('/admin/connections'); } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { variant: 'quiet', size: 'sm' }))))))) : el('p', { class: 'muted', style: { margin: 0 } }, 'עדיין אין חיבורים פעילים.'),
      mcp.allowed ? el('details', {}, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'מפתח אישי (לכלים שמזדהים עם מפתח, למשל Claude Code)'),
        el('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } },
          el('p', { class: 'field-hint', style: { margin: 0 } }, 'המפתח פועל בשמך, לא פג מעצמו, ומוצג פעם אחת בלבד. שולחים אותו בכותרת Authorization: Bearer.'),
          el('div', { class: 'inline-row' }, el('div', { style: { flex: '1 1 260px' } }, field('שם לחיבור', tokenName)), button('יצירת מפתח אישי', async () => {
            try {
              const r = await api('POST', '/api/mcp/token', { name: tokenName.value });
              const shown = input({ value: r.token, readonly: true, dir: 'ltr', 'aria-label': 'המפתח האישי' });
              const d = dialog({ title: 'המפתח האישי נוצר', size: 'md', onClose: () => go('/admin/connections'), body: el('div', { style: { display: 'grid', gap: '12px' } },
                el('p', { style: { margin: 0 } }, 'המפתח מוצג עכשיו פעם אחת בלבד. במסד נשמר רק גיבוב שלו.'), shown),
                actions: [button('העתקה', async () => { try { await navigator.clipboard.writeText(r.token); toast('הועתק'); } catch { shown.select(); } }, { variant: 'primary', iconName: 'copy' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
            } catch (err) { toast(err.message, { kind: 'error' }); }
          }, { iconName: 'plus' })))) : el('p', { class: 'muted', style: { margin: 0 } }, 'לחשבון שלך אין הרשאה לחבר עוזר חיצוני (ההרשאה "חיבור Claude או ChatGPT לחשבון").')));
  }

  // ===== סמס למספרים ישראליים =====
  const ilResult = el('p', { class: 'field-hint', style: { margin: 0 }, role: 'status' });
  const ilPhone = input({ type: 'tel', dir: 'ltr', placeholder: '058-555-0123', 'aria-label': 'מספר ישראלי לבדיקה' });
  const israelCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'סמס למספרים ישראליים')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
    el('dl', { class: 'facts' }, line('ספק ישראלי (GlobalSMS)', i.sms?.israel, i.sms?.israel ? `מוגדר · שם השולח ${i.sms.israelSender}` : 'לא הוגדר בשרת'),
      i.sms?.israel ? line('כתובת השרת אצל הספק', true, `${i.sms.israelHost ?? ''}${i.sms.israelViaProxy ? ' · דרך שרת מתווך' : ' · בלי צורך ב־IP קבוע'}`) : null),
    el('p', { class: 'field-hint', style: { margin: 0 } }, i.sms?.israel ? 'קוד כניסה והודעות למספר ישראלי (‎+972) נשלחים דרך הספק הישראלי, בשם השולח המאומת. מספרים אמריקאיים ממשיכים דרך איבנט.'
      : 'כדי להפעיל, שומרים את מפתח ה־API של GlobalSMS בהגדרות השרת ב־Heroku, בשם GLOBALSMS_API_KEY. השרת מתחיל מחדש מעצמו, ואז מופיע כאן כפתור "בדיקת חיבור". מספרים אמריקאיים ממשיכים דרך איבנט.'),
    i.sms?.israel ? el('div', { class: 'inline-row' },
      button('בדיקת חיבור', async () => {
        ilResult.textContent = 'בודק…';
        try { const r = await api('GET', '/api/sms/israel'); ilResult.textContent = r.error ? `החיבור נכשל: ${r.error}` : `החיבור תקין. יתרה: ${r.balance} הודעות.`; } catch (err) { ilResult.textContent = err.message; }
      }, { iconName: 'refresh' }),
      el('div', { style: { flex: '0 1 220px' } }, ilPhone),
      button('שליחת הודעת בדיקה', async () => {
        if (!ilPhone.value.trim()) { ilPhone.focus(); return; }
        try { const r = await api('POST', '/api/sms/israel/test', { phone: ilPhone.value }); ilResult.textContent = `הודעת הבדיקה נשלחה. בדוק שהיא הגיעה מהשם ${r.sender}.`; } catch (err) { ilResult.textContent = `השליחה נכשלה: ${err.message}`; }
      }, { iconName: 'send' })) : null,
    ilResult));
  // ===== וואטסאפ =====
  const waHost = el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } }, skeleton(2));
  const waCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'וואטסאפ')), waHost);
  const drawWa = () => api('GET', '/api/wa/status').then(w => {
    const hook = `${location.origin}/api/wa/webhook`;
    waHost.replaceChildren(
      el('dl', { class: 'facts' }, line('המספר העסקי', w.configured && !w.error, !w.configured ? 'לא הוגדר בשרת' : w.error ? `החיבור נכשל: ${w.error}` : `${w.name ?? ''} · ${w.number ?? ''}${w.demo ? ' (הדגמה)' : ''}`),
        w.configured ? line('קבלת הודעות (webhook)', w.hasSecret && w.hasVerifyToken, w.hasSecret && w.hasVerifyToken ? (w.lastIncomingAt ? `פעיל · הודעה אחרונה: ${hebrewDateTime(w.lastIncomingAt)}` : 'מוגדר · עדיין לא התקבלה הודעה') : 'חסר סוד האפליקציה או מילת האימות') : null,
        // round 22: the template only; whether codes go by WhatsApp is the switch on the tablets screen (src/wa-codes.mjs)
        w.configured ? line('קודי אימות בוואטסאפ', !!w.loginTemplate, w.loginTemplate ? `תבנית ${w.loginTemplate} · מדליקים ומכבים בניהול ← טאבלטים ← "כניסה בטאבלטים ובאתר"` : 'לא הוגדר (צריך תבנית אימות מאושרת)') : null,
        w.configured ? [el('dt', {}, 'הודעות עד כה'), el('dd', {}, `${w.received ?? 0} התקבלו · ${w.sent ?? 0} נשלחו`)] : null),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'החיבור הרשמי של Meta (WhatsApp Cloud API). הודעות נכנסות מגיעות לכתובת שלמטה, חתומות; הודעה בלי חתימה תקינה נדחית. ההודעות נשמרות מוצפנות. לפי כללי וואטסאפ, הודעה חופשית אפשר לשלוח עד 24 שעות אחרי ההודעה האחרונה של הנמען, ואחרי זה רק תבנית מאושרת.'),
      el('div', { class: 'copy-row' }, el('code', { class: 'ltr', dir: 'ltr' }, hook), button('העתקה', async () => { try { await navigator.clipboard.writeText(hook); toast('הכתובת הועתקה'); } catch { toast('לא הצלחנו להעתיק', { kind: 'error' }); } }, { size: 'sm', iconName: 'copy' })),
      // החיבור נעשה מתוך המערכת: שלושה ערכים מ־Meta, והשאר מוגדר לבד
      el('div', { class: 'toolbar' },
        w.viaServer ? el('span', { class: 'muted' }, 'החיבור מוגדר בהגדרות השרת.') : button(w.configured ? 'חיבור מחדש' : 'חיבור וואטסאפ', async () => { const m = await import('./wa-templates.mjs'); m.openWaWizard({ onDone: drawWa }); }, { variant: w.configured ? 'secondary' : 'primary', iconName: 'chat' }),
        button('תבניות', async () => { const m = await import('./wa-templates.mjs'); m.openTemplates(); }, { iconName: 'file' }),
        w.configured ? button('פרופיל העסק', async () => { const m = await import('./wa-templates.mjs'); m.openWaProfile(); }, { iconName: 'user' }) : null,
        w.configured && !w.viaServer && !w.demo ? button('ניתוק', async () => {
          if (!(await confirmDialog({ title: 'ניתוק וואטסאפ', message: 'המפתחות יימחקו מהמערכת, ושליחה וקבלה של הודעות וואטסאפ ייפסקו. ההודעות שכבר נשמרו נשארות.', confirmLabel: 'ניתוק', danger: true }))) return;
          try { await api('POST', '/api/wa/setup/clear', {}); toast('וואטסאפ נותק'); drawWa(); } catch (err) { toast(err.message, { kind: 'error' }); }
        }, { variant: 'quiet', size: 'sm' }) : null));
  }, err => waHost.replaceChildren(el('p', { class: 'muted' }, err.message)));
  drawWa();

  // ===== איבנט: הודעות סמס נכנסות בזמן אמת =====
  const evHost = el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } }, skeleton(2));
  const evCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'איבנט: הודעות נכנסות בזמן אמת')), evHost);
  const drawEvant = w => {
    const copy = async () => { try { await navigator.clipboard.writeText(w.url); toast('הכתובת הועתקה'); } catch { toast('לא הצלחנו להעתיק', { kind: 'error' }); } };
    evHost.replaceChildren(...[
      el('dl', { class: 'facts' }, line('כתובת לקבלת הודעות (webhook)', w.configured && !!w.lastAt, !w.configured ? 'עוד לא נוצרה' : w.lastAt ? `פעילה · ${w.received} הודעות · אחרונה: ${hebrewDateTime(w.lastAt)}` : 'נוצרה · עדיין לא התקבלה הודעה')),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'איבנט שולחת לכתובת הזו כל הודעת סמס נכנסת, מיד כשהיא מגיעה. הכתובת כוללת מפתח סודי: לא לשתף אותה. לפני שהודעה נשמרת המערכת מוודאת מול איבנט שהיא באמת קיימת שם.'),
      w.configured ? el('div', { class: 'copy-row' }, el('code', { class: 'ltr', dir: 'ltr' }, `${w.url.slice(0, 58)}…`), button('העתקת הכתובת', copy, { size: 'sm', iconName: 'copy' })) : null,
      w.configured ? el('ol', { class: 'steps' }, el('li', {}, 'העתק את הכתובת.'), el('li', {}, 'באיבנט: Settings ← Webhooks.'), el('li', {}, 'הדבק בשדה Incoming Message Webhook ולחץ Save Changes.')) : null,
      el('div', { class: 'toolbar' }, button(w.configured ? 'יצירת כתובת חדשה' : 'יצירת כתובת', async () => {
        if (w.configured && !(await confirmDialog({ title: 'כתובת חדשה', message: 'הכתובת הקודמת תפסיק לעבוד מיד, וצריך יהיה להדביק את החדשה באיבנט.', confirmLabel: 'יצירת כתובת חדשה', danger: true }))) return;
        try { await api('POST', '/api/evant/webhook/new', {}); drawEvant(await api('GET', '/api/evant/webhook')); toast('הכתובת נוצרה'); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { iconName: 'refresh', size: 'sm', variant: w.configured ? 'quiet' : 'primary' }))].filter(Boolean));
  };
  api('GET', '/api/evant/webhook').then(drawEvant, err => evHost.replaceChildren(el('p', { class: 'muted' }, err.message)));

  // ===== הבוט (round 11): כל ההגדרות עברו למסך "הבוט" (/bot). כאן רק המצב וקישור. =====
  const botHost = el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } }, skeleton(2));
  const botCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הבוט: סמס ווואטסאפ'), el('a', { class: 'btn btn-secondary btn-sm', href: '/bot' }, icon('chat', { size: 16 }), 'למסך הבוט')), botHost);
  api('GET', '/api/bot/overview').then(o => {
    const st = c => (!o[c].enabled ? 'כבוי' : o[c].live ? 'באוויר' : 'בבדיקה (טיוטות ומספרי בדיקה)');
    botHost.replaceChildren(el('dl', { class: 'facts' },
      [el('dt', {}, 'ערוץ התלמידים'), el('dd', {}, st('students'))], [el('dt', {}, 'ערוץ הרבנים והצוות'), el('dd', {}, st('staff'))],
      [el('dt', {}, 'הצעות שממתינות לקוד'), el('dd', {}, o.openRequests ? String(o.openRequests) : 'אין')]),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'מה הבוט עונה, הנחיות מותאמות, גישת תלמידים, הודעות אוטומטיות, שעות שקט, מספרי בדיקה, עלייה לאוויר, יומן וסימולטור: במסך "הבוט".'));
  }, err => botHost.replaceChildren(el('p', { class: 'muted' }, err.message)));

  // ===== יכולות: מתג לכל יכולת, לכל המערכת =====
  const featHost = el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } }, skeleton(3));
  const featCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'יכולות המערכת'),
    el('div', { class: 'card-actions' }, button('היכולות שלי', () => ctx.openFeatures?.(), { size: 'sm', iconName: 'sliders', variant: 'quiet' }))), featHost);
  api('GET', '/api/features').then(f => featHost.replaceChildren(
    el('p', { class: 'muted', style: { margin: 0 } }, 'יכולת כבויה כאן נעלמת לכל המשתמשים. יכולת פעילה: כל משתמש יכול לכבות אותה לעצמו ("הגדרות תצוגה" ← "היכולות שלי").'),
    ...f.features.filter(x => !x.place).map(x => el('label', { class: 'feature-row' }, el('input', { type: 'checkbox', checked: x.enabled, disabled: !f.canManage, onchange: async e => {
      try { await api('POST', '/api/features', { key: x.key, enabled: e.target.checked }); toast(e.target.checked ? 'הופעל' : 'כובה לכל המערכת'); } catch (err) { e.target.checked = !e.target.checked; toast(err.message, { kind: 'error' }); }
    } }), el('span', {}, el('strong', {}, x.label), el('span', { class: 'tag' }, x.group), el('span', { class: 'field-hint' }, x.hint))))),
  err => featHost.replaceChildren(el('p', { class: 'muted' }, err.message)));

  const gmailNote = (i.mail ?? []).some(a => a.connected && a.canMarkRead === false)
    ? el('p', { class: 'notice notice-info', style: { margin: '0 0 10px' } }, icon('info'), 'מייל שנפתח במערכת מסומן כנקרא במערכת. כדי שהסימון יעבור גם ל־Gmail צריך לחבר מחדש את התיבות פעם אחת, עם ההרשאה החדשה (שינוי תוויות).') : null;

  // ===== הגיליון החי ב־Google Sheets =====
  const liveHost = el('div', { style: { display: 'grid', gap: '12px' } }, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
  const liveCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הגיליון החי ב־Google Sheets')), el('div', { class: 'card-body' }, liveHost));
  const drawLive = async () => {
    let st;
    try { st = await api('GET', '/api/live-sheet'); } catch (err) { liveHost.replaceChildren(el('p', { class: 'muted' }, err.message)); return; }
    const intro = el('p', { class: 'field-hint', style: { margin: 0 } }, 'גיליון במבנה של "נוכחות תשפ״ז מתעדכן יומית" (סיכומי תקופות ורישום יומי). כל שינוי במערכת מגיע אליו תוך כמה שניות. מי שיש לו הרשאת עריכה לקובץ יכול לתקן בלשונית "רישום יומי" את הימים האחרונים: V נוכח, X נעדר, מספר = דקות איחור, A = אישור (הערה על המשבצת נשמרת כהערת האישור), ריק = ניקוי. כשאותה משבצת השתנתה גם במערכת: אישור מנצח תמיד חיסור, ואחרת קובע השינוי האחרון.');
    if (!st.id) {
      liveHost.replaceChildren(intro, el('div', { class: 'form-actions' }, button('יצירת הגיליון החי', async () => {
        try { const r = await api('POST', '/api/live-sheet/create', {}); toast('הגיליון נוצר ומתעדכן'); window.open(r.url, '_blank', 'noopener'); drawLive(); }
        catch (err) { toast(err.message, { kind: 'error', duration: 12_000 }); }
      }, { variant: 'primary', iconName: 'table', busyLabel: 'יוצר את הגיליון…' })));
      return;
    }
    const days = input({ type: 'number', min: 0, max: 60, value: st.editDays, inputmode: 'numeric' });
    const importMode = select([['auto', 'אוטומטית (תוך פחות מדקה)'], ['manual', 'רק ברענון ידני']], { value: st.importMode ?? 'auto' });
    const r = st.lastResult;
    liveHost.replaceChildren(intro,
      el('dl', { class: 'facts' },
        el('dt', {}, 'עדכון אחרון'), el('dd', {}, st.lastSync ? `${hebrewDateTime(st.lastSync)}${st.lastMs ? ` (${Math.round(st.lastMs / 100) / 10} שניות)` : ''}` : '—'),
        st.lastCheck ? [el('dt', {}, 'בדיקה אחרונה של הגיליון'), el('dd', {}, hebrewDateTime(st.lastCheck))] : null,
        el('dt', {}, 'תלמידים בגיליון'), el('dd', {}, String(st.students ?? '—')),
        el('dt', {}, 'שינויים מהגיליון'), el('dd', {}, `${st.edits} עד היום${r ? ` · בקליטה האחרונה: ${r.applied} נשמרו${r.conflicts ? `, ${r.conflicts} לא נקלטו (במערכת קבע שינוי מאוחר יותר או אישור)` : ''}${r.rejected ? `, ${r.rejected} לא מוכרים` : ''}` : ''}`),
        st.importMode === 'manual' || st.pending ? [el('dt', {}, 'ממתינים לרענון'), el('dd', {}, st.pending ? el('span', { class: 'pill pill-late' }, `${st.pending} שינויים בגיליון`) : 'אין')] : null,
        st.lastError ? [el('dt', {}, 'תקלה אחרונה'), el('dd', {}, el('span', { class: 'pill pill-absent' }, st.lastError))] : null),
      el('div', { class: 'toolbar' }, el('a', { class: 'btn btn-primary', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'פתיחת הגיליון'),
        button('שיתוף', async () => { const m = await import('../export.mjs'); m.manageSheet(st.id); }, { iconName: 'users' }),
        button('רענון עכשיו', async () => {
          try { const x = await api('POST', '/api/live-sheet/sync', { refresh: true }); toast(x.applied ? `הגיליון רוענן · ${x.applied} שינויים מהגיליון נשמרו` : 'הגיליון רוענן'); drawLive(); }
          catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
        }, { iconName: 'refresh', busyLabel: 'מרענן…' })),
      el('div', { class: 'form-grid' }, field('אפשר לתקן בגיליון כמה ימים אחורה', days, { hint: '0 = הגיליון לקריאה בלבד' }),
        field('קליטת שינויים מהגיליון', importMode, { hint: 'ברענון ידני השינויים נשארים בגיליון עד "רענון עכשיו" (כאן, או בתיבת הסימון שבראש הלשונית "רישום יומי")' })),
      el('div', { class: 'form-actions' }, button('שמירה', async () => {
        try { await api('POST', '/api/live-sheet/settings', { editDays: Number(days.value), importMode: importMode.value }); toast('נשמר'); drawLive(); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'secondary' })));
  };
  drawLive();

  // ===== גיבוי שבועי ל־Google Drive =====
  const backupHost = el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } });
  const backupCard = el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'גיבוי שבועי ל־Google Drive')), backupHost);
  const drawBackup = async () => {
    let b; try { b = await api('GET', '/api/backup'); } catch (err) { backupHost.replaceChildren(el('p', { class: 'muted' }, err.message)); return; }
    backupHost.replaceChildren(...[el('p', { class: 'field-hint', style: { margin: 0 } }, 'בכל יום ראשון בלילה עותק של כל נתוני המערכת עולה לתיקייה "גיבויים של מערכת הרישום" ב־Drive של hanhala@school.example (מחוץ ל־Heroku). שדות מוצפנים נשארים מוצפנים. נשמרים שמונת הגיבויים האחרונים.'),
      el('dl', { class: 'facts' }, el('dt', {}, 'גיבוי אחרון'), el('dd', {}, b.last ? `${hebrewDateTime(b.last.at)} · ${Math.round(b.last.bytes / 1024).toLocaleString('he-IL')} KB · ${b.last.rows.toLocaleString('he-IL')} שורות` : 'עדיין לא נעשה'),
        b.error ? [el('dt', {}, 'תקלה אחרונה'), el('dd', {}, el('span', { class: 'pill pill-absent' }, b.error.message))] : null),
      ctx.me.role === 'admin' ? el('div', {}, button('גיבוי עכשיו', async () => { try { const r = await api('POST', '/api/backup/run', {}); toast(`הגיבוי נשמר: ${r.name}`); drawBackup(); } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); } }, { iconName: 'upload', busyLabel: 'מגבה…' })) : null].filter(Boolean));
  };
  drawBackup();

  // הנחיות סגנון וידע: מצטרפות לכל שאלה לעוזר ולכל ניסוח קצר
  const styleText = el('textarea', { class: 'input', rows: 14, maxlength: 30000, dir: 'auto', 'aria-label': 'הנחיות סגנון וידע לעוזר' });
  const styleBox = el('details', { class: 'ai-style' }, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'הנחיות סגנון וידע לעוזר'),
    el('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } },
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'כאן כותבים איך הישיבה מנסחת הודעות (פתיחה, חתימה, טון), מבנה טפסים, וכללים קבועים. ההנחיות מצטרפות לכל שאלה ולכל ניסוח, כך שהעוזר כותב בסגנון של הישיבה בלי שצריך להסביר לו בכל פעם.'),
      styleText,
      el('div', { class: 'form-actions' }, button('שמירת ההנחיות', async () => { try { await api('POST', '/api/ai/style', { text: styleText.value }); toast('ההנחיות נשמרו'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { size: 'sm' }))));
  api('GET', '/api/ai/style').then(r => { styleText.value = r.text; }, () => { styleBox.hidden = true; });

  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'עוזר AI')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      el('dl', { class: 'facts' }, line('מפתח API בשרת', ai.configured, ai.demo ? 'הדגמה (בלי מודל אמיתי)' : ai.configured ? 'מוגדר' : 'חסר'),
        ai.month ? [el('dt', {}, 'שימוש החודש'), el('dd', {}, `${ai.month.answers} תשובות · כ־$${ai.month.cost.toFixed(2)} (הערכה לפי מספר הטוקנים)`)] : null),
      ai.configured ? null : el('p', { class: 'notice' }, icon('info'), 'כדי להפעיל את העוזר צריך להגדיר בשרת את המשתנה ANTHROPIC_API_KEY. המפתח נשמר בהגדרות השרת בלבד ואינו מוצג במערכת.'),
      el('label', { class: 'check' }, enabled, 'העוזר פעיל'),
      styleBox,
      el('div', { class: 'form-grid' }, field('מודל למצב "רגיל"', model, { hint: 'Opus מדייק יותר בסיכומים ארוכים. Sonnet מהיר יותר ועולה כחצי. בכל שאלה אפשר לבחור גם "מהיר" או "מעמיק" בחלונית העוזר.' }), field('עומק העיון', effort)),
      el('div', { style: { display: 'grid', gap: '6px' } }, el('label', { class: 'check' }, confirmWrites, 'אישור לפני ביצוע פעולות כתיבה (מומלץ)'),
        el('p', { class: 'field-hint' }, 'בעוזר שבתוך המערכת: כל פעולה מוצגת קודם בכרטיס עם הפרטים המדויקים, ומתבצעת רק אחרי לחיצה על "מאשר". ב־Claude וב־ChatGPT האישור נקבע בהגדרות החיבור שם, לכל פעולה.'),
        confirmWarn),
      el('div', { style: { display: 'grid', gap: '6px' } }, el('label', { class: 'check' }, aiSensitive, 'מידע רגיש מטופסי הקבלה לעוזר ולחיבורים'),
        el('p', { class: 'field-hint' }, 'ת״ז, דרכון, מידע רפואי ושאלות המשפחה והרקע, שהתלמידים הסכימו למסור. נמסרים רק למי שמנהל את קבלת התלמידים (כמו במסך), בעוזר וב־Claude / ChatGPT. כבוי: לא נמסרים לאף אחד.')),
      el('p', { class: 'field-hint', style: { margin: 0 } }, 'העוזר רואה רק מה שהמשתמש ששואל רשאי לראות, ופועל רק בהרשאות שלו. כל שאלה נרשמת ביומן הפעולות, כולל אילו תלמידים נבדקו, וכל פעולה נרשמת בהיסטוריה.'),
      el('div', { class: 'form-actions' }, button('שמירה', async () => {
        try { await api('POST', '/api/ai/settings', { enabled: enabled.checked, model: model.value, effort: effort.value, confirmWrites: confirmWrites.checked, aiSensitive: aiSensitive.checked }); toast('ההגדרות נשמרו'); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'primary' })))),
    mcpCard, syncCard, clientsCard, liveCard, backupCard, waCard, evCard, botCard, israelCard, featCard,
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מייל וסמס')), el('div', { class: 'card-body' }, gmailNote,
      el('dl', { class: 'facts' }, (i.mail ?? []).map(a => line(a.address, a.connected, a.connected ? 'מחובר' : 'לא מחובר')),
        line('שליחת סמס (איבנט)', i.sms?.configured, i.sms?.demo ? 'הדגמה' : i.sms?.configured ? 'מחובר' : 'לא הוגדר'), line('סמס נכנס (איבנט)', i.sms?.inbox, i.sms?.demo ? 'הדגמה' : i.sms?.inbox ? 'מחובר' : 'לא הוגדר')),
      el('p', { class: 'field-hint' }, 'החיבורים מוגדרים בהגדרות השרת. המפתחות והסיסמאות אינם מוצגים כאן.'))));
}

// ===== יומנים ותקלות =====
const LOG_TYPES = [['faults', 'תקלות'], ['audit', 'פעולות'], ['logins', 'כניסות'], ['marks', 'רישומי נוכחות'], ['messages', 'משלוחי הודעות']];
// יומן הכניסות: איך נכנסו (סיסמה, קוד, מפתח גישה), למה נכשל, וקוד השגיאה של חסימה (אותו קוד שהמשתמש ראה)
const LOGIN_METHOD = { password: 'סיסמה', code: 'קוד חד־פעמי', passkey: 'מפתח גישה', 'password-change': 'החלפת סיסמה' };
const LOGIN_REASON = { 'wrong-password': 'סיסמה שגויה', 'wrong-code': 'קוד שגוי', 'wrong-current-password': 'הסיסמה הנוכחית שגויה', inactive: 'החשבון לא פעיל', 'passkey-unknown': 'מפתח לא מוכר',
  'passkey-signature': 'חתימה לא תקינה', 'passkey-counter': 'מונה המפתח לא התקדם (ייתכן שהועתק)', 'passkey-challenge': 'בקשה ישנה', 'passkey-origin': 'מאתר אחר', 'passkey-uv': 'בלי אימות במכשיר' };
const BLOCK_KIND = { password: 'כניסה בסיסמה', code: 'קוד שגוי', 'code-send': 'בקשות קוד', passkey: 'מפתח גישה', 'password-change': 'החלפת סיסמה', 'mcp-token': 'חיבור AI חיצוני', 'bot-check': 'בדיקת "אני לא רובוט"', marks: 'רישומים מזויפים', webhook: 'webhook' };
function loginDetail(r) {
  const a = r.after ?? {};
  const parts = [];
  if (a.method && LOGIN_METHOD[a.method]) parts.push(LOGIN_METHOD[a.method]);
  if (a.passkey) parts.push(a.passkey);
  if (a.reason) parts.push(r.action === 'auth.bot_failed' ? (a.reason === 'missing' ? 'בלי בדיקה (כנראה תוכנה אוטומטית)' : `Cloudflare: ${a.reason}`) : LOGIN_REASON[a.reason] ?? a.reason);
  if (r.action === 'auth.blocked') parts.push(`${BLOCK_KIND[a.kind] ?? a.kind ?? ''}${a.retryAfter ? ` · המתנה ${Math.ceil(a.retryAfter / 60)} דק׳` : ''}`);
  if (a.sessions != null) parts.push(`${a.sessions} חיבורים${a.devices?.length ? ` · בוטלו: ${a.devices.join(', ')}` : ''}`);
  return el('span', { class: 'log-summary' }, parts.filter(Boolean).join(' · '), a.code ? el('span', { class: 'tag ltr', dir: 'ltr', title: 'קוד השגיאה שהמשתמש ראה' }, a.code) : null,
    a.ip ? el('span', { class: 'muted ltr', dir: 'ltr', style: { marginInlineStart: '6px', fontSize: '.8rem' } }, a.ip) : null);
}
const ACTIONS = {
  'user.login': 'כניסה למערכת', 'user.password_reset': 'איפוס סיסמה', 'user.create': 'יצירת משתמש', 'user.update': 'עדכון משתמש', 'student.update': 'עדכון פרטי תלמיד', 'evant.selfreg.match': 'מספר מהרשמה עצמית באיבנט', 'evant.selfreg.apply': 'מספר מהרשמה עצמית: נוסף במסך', 'evant.selfreg.undo': 'מספר מהרשמה עצמית: העדכון בוטל', 'evant.selfreg.dismiss': 'מספר מהרשמה עצמית: נדחה', 'evant.selfreg.groups': 'מספר מהרשמה עצמית: קבוצות באיבנט', 'family.update': 'עדכון פרטי הורים',
  'student.status': 'שינוי סטטוס', 'student.photo': 'עדכון תמונה', 'student.photo_remove': 'הסרת תמונה', 'note.create': 'הוספת הערה', 'note.classify': 'שינוי סיווג הערה',
  'attendance.edit': 'תיקון רישום', 'attendance.rejected': 'רישום שנדחה', 'approval.create': 'יצירת אישור', 'approval.cancel': 'ביטול אישור', 'device.enroll': 'רישום טאבלט', 'device.revoke': 'ביטול טאבלט', 'device.wipe': 'מכשיר שבוטל דיווח לפני מחיקת הנתונים שבו', 'device.wipe_incomplete': 'מחיקת הנתונים במכשיר שבוטל לא הושלמה: חלק מהם אולי נשארו בו',
  'settings.save': 'שינוי הגדרות', 'settings.ai': 'הגדרות AI', 'dorms.save': 'עדכון רשימת פנימיות', 'sync.run': 'הפעלת סנכרון מדעתא', 'sync.settings': 'הגדרות הסנכרון מדעתא', 'import.daata': 'סנכרון מדעתא', 'integration.create': 'יצירת מפתח למערכת חיצונית', 'integration.revoke': 'ביטול מפתח של מערכת חיצונית', 'smart.lists': 'עדכון רשימות המכשירים', 'ui.default': 'קביעת תצוגת ברירת מחדל', 'message.send': 'שליחת הודעה', 'sms.reply': 'מענה בסמס', 'summons.update': 'עדכון קריאה למשגיח',
  'mcp.call': 'פעולה דרך חיבור AI חיצוני', 'mcp.connect': 'חיבור עוזר AI חיצוני', 'mcp.revoke': 'ניתוק חיבור AI חיצוני', 'mcp.token': 'יצירת מפתח אישי לחיבור AI', 'user.delete': 'מחיקת משתמש',
  'user.password_change': 'החלפת סיסמה', 'sms.israel_test': 'הודעת בדיקה לספק הסמס הישראלי',
  'approval.update': 'עריכת אישור', 'approval.restore': 'שחזור אישור', 'audit.undo': 'ביטול פעולה מהיומן', 'attendance.restore': 'שחזור רישום שנדחה', 'wa.profile': 'עדכון פרופיל העסק בוואטסאפ', 'bot.draft': 'טיוטת תשובה של הבוט', 'bot.whatsapp': 'הבוט בוואטסאפ', 'bot.request': 'בקשה מהבוט', 'bot.request.approve': 'אישור בקשה מהבוט', 'bot.request.dismiss': 'סגירת בקשה מהבוט', 'bot.request.correct': 'תיקון לבקשה מהבוט', 'bot.request_channels': 'ערוצי הבקשות מהבוט', 'bot.test': 'בדיקת הבוט', 'settings.bot': 'הגדרות הבוט', 'settings.ai_style': 'הנחיות סגנון לעוזר ה־AI', 'settings.feature': 'הפעלה או כיבוי של יכולת', 'settings.whatsapp_codes': 'קודי אימות בוואטסאפ: הדלקה או כיבוי', 'export.sheets': 'ייצוא ל־Google Sheets', 'export.sheets.share': 'שיתוף גיליון Google', 'wa.setup': 'חיבור וואטסאפ', 'wa.setup.clear': 'ניתוק וואטסאפ', 'wa.template.submit': 'שליחת תבנית וואטסאפ לאישור', 'evant.webhook.new': 'כתובת חדשה להודעות מאיבנט', 'smart.import': 'ייבוא מגיליון המעקב', 'mail.trash': 'העברת מייל לאשפה', 'mail.spam': 'סימון מייל כספאם', 'declaration.sign': 'הצהרת רושם', 'settings.declaration': 'הגדרות הצהרת הרושם', 'student.status.delete': 'הסרת שורה מהיסטוריית הסטטוס', 'ai.draft': 'ניסוח קצר מה־AI', 'document.update': 'עדכון מסמך', 'document.classify': 'שינוי סיווג מסמך', 'mail.remind': 'תזכורת על מייל',
  'portal.settings': 'האזור האישי: שינוי הגדרות', 'portal.block': 'האזור האישי: חסימה', 'portal.unblock': 'האזור האישי: שחרור חסימה',
  'portal.message_create': 'האזור האישי: הודעה חדשה להורים', 'portal.message_update': 'האזור האישי: עדכון הודעה להורים', 'portal.message_delete': 'האזור האישי: מחיקת הודעה להורים',
  'portal.message_take': 'האזור האישי: לקיחת הודעה של כותב אחר', 'portal.message_reshow': 'האזור האישי: הצגה מחדש של הודעה לכולם',
  'portal.edit_approve': 'האזור האישי: אישור עריכת פרטים', 'portal.edit_reject': 'האזור האישי: דחיית עריכת פרטים', 'portal.edit_revert': 'האזור האישי: שחזור עריכת פרטים',
  'portal.request': 'האזור האישי: בקשה לאישור', 'portal.request_cancel': 'האזור האישי: ביטול בקשה לאישור', 'portal.subscription': 'האזור האישי: הגדרת סיכום נוכחות',
  'portal.preview': 'האזור האישי: תצוגה כהורה', 'portal.run': 'האזור האישי: הרצה של עבודת הרקע', 'portal.legacy_import': 'האזור האישי: ייבוא מהאזור האישי הישן',
  'portal.wa_template': 'האזור האישי: תבנית וואטסאפ לסיכום',
  'wa.send': 'שליחת וואטסאפ', 'ai.action_approved': 'אישור פעולה שהעוזר הציע', 'ai.action_declined': 'דחיית פעולה שהעוזר הציע',
  'mail.read': 'קריאת מייל', 'mail.send': 'שליחת מייל', 'document.upload': 'העלאת מסמך', 'document.view': 'צפייה במסמך', 'document.delete': 'מחיקת מסמך', 'smart.update': 'עדכון מעקב מכשיר', 'smart.check': 'בדיקה טכנית', 'ai.ask': 'שאלה לעוזר AI',
  'auth.login_failed': 'ניסיון כניסה שנכשל', 'auth.blocked': 'נחסם זמנית (יותר מדי ניסיונות)', 'auth.bot_failed': 'בדיקת "אני לא רובוט" נכשלה', 'auth.passkey_add': 'הוספת מפתח גישה', 'auth.passkey_remove': 'הסרת מפתח גישה',
  'auth.signout_all': 'ניתוק מכל המכשירים', 'auth.session_revoke': 'ניתוק חיבור', 'auth.session_ended_remote': 'מכשיר שנותק מרחוק התחבר ויצא', 'user.rename': 'שינוי שם של משתמש',
  // round 22: the Google Play reviewer account (src/play-reviewer-routes.mjs)
  'auth.reviewer_on': 'חשבון הבודקים של Google Play הודלק', 'auth.reviewer_off': 'חשבון הבודקים של Google Play כובה', 'auth.reviewer_password': 'נקבעה סיסמה לחשבון הבודקים',
  'auth.reviewer_config': 'שינוי בחשבון הבודקים (משתמש, קבוצה או שם משתמש)', 'auth.reviewer_refused': 'כניסה לחשבון הבודקים נחסמה',
  'event.create': 'יצירת אסיפה או מבחן', 'event.update': 'עריכת אסיפה או מבחן', 'event.invitees': 'עדכון מוזמנים לאירוע', 'event.refresh': 'רענון מוזמנים לפי הסינון', 'event.cancel': 'ביטול אירוע', 'event.restore': 'החזרת אירוע', 'event.delete': 'מחיקת אירוע', 'event.mark': 'רישום נוכחות באירוע', 'event.grade': 'רישום ציונים',
};
const SEVERITY = { info: ['לידיעה', 'pill-none'], warn: ['אזהרה', 'pill-late'], error: ['חמורה', 'pill-absent'] };
const FAULT_KIND = { attendance: 'רישום נוכחות', sms: 'סמס', email: 'מייל', ai: 'AI', sync: 'סנכרון', import: 'ייבוא', system: 'מערכת' };
const MSG_STATUS = { sent: ['נשלח', 'pill-present'], failed: ['נכשל', 'pill-absent'], uncertain: ['לא ודאי', 'pill-late'], queued: ['ממתין', 'pill-none'], sending: ['בשליחה', 'pill-none'], skipped: ['דולג', 'pill-none'] };

export async function logs(body) {
  const st = { type: LOG_TYPES.some(t => t[0] === param('type')) ? param('type') : 'faults', q: param('q') ?? '', from: param('from'), to: param('to'), order: param('order') ?? 'newest', extra: param('f') ?? '', page: Math.max(0, (Number(param('p')) || 1) - 1), size: Number(loadPref('logPageSize', 60)) || 60 };
  const host = el('div', {});
  const moreHost = el('div', {});
  let rows = [];
  const q = input({ type: 'search', value: st.q, placeholder: 'חיפוש: שם, פעולה, מייל…', 'aria-label': 'חיפוש ביומן' });
  const from = hebrewDatePicker({ label: 'מתאריך', allowEmpty: true, value: st.from ?? null, onChange: v => { st.from = v; load(); } });
  const to = hebrewDatePicker({ label: 'עד תאריך', allowEmpty: true, value: st.to ?? null, onChange: v => { st.to = v; load(); } });
  const order = select([['newest', 'מהחדש לישן'], ['oldest', 'מהישן לחדש']], { value: st.order, 'aria-label': 'סדר', onchange: e => { st.order = e.target.value; load(); } });
  const extraHost = el('span', {});
  const typeTabs = el('div', {});
  const drawTabs = () => typeTabs.replaceChildren(tabs(LOG_TYPES, st.type, k => { st.type = k; st.extra = ''; drawTabs(); load(); }));

  const detail = (title, obj) => dialog({ title, size: 'md', body: el('pre', { class: 'log-json', dir: 'ltr' }, JSON.stringify(obj, null, 2)) });
  // פרטי פעולה: מה בדיוק השתנה (בעברית), ומתחת הנתונים המלאים כפי שנשמרו. לאדמין: כפתור שמחזיר את המצב הקודם.
  const undo = async r => {
    if (!(await confirmDialog({ title: 'ביטול הפעולה', message: `${ACTIONS[r.action] ?? r.action}${r.target ? `: ${r.target}` : ''}. ${r.summary ?? ''}\n\nהמצב שהיה לפני הפעולה יוחזר. הביטול עצמו נרשם ביומן.`, confirmLabel: 'כן, לבטל את הפעולה', cancelLabel: 'להשאיר', danger: true }))) return;
    try { await api('POST', '/api/logs/undo', { id: r.id }); toast('הפעולה בוטלה והמצב הקודם הוחזר'); load(true); } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const auditDetail = r => {
    const d = dialog({ title: ACTIONS[r.action] ?? r.action, size: 'md', body: el('div', { style: { display: 'grid', gap: '12px' } },
      el('dl', { class: 'facts' }, el('dt', {}, 'מתי'), el('dd', {}, hebrewDateTime(r.at)), el('dt', {}, 'מי'), el('dd', {}, `${r.user}${r.role ? ` (${ROLES[r.role] ?? r.role})` : ''}`),
        r.target ? [el('dt', {}, 'על מה'), el('dd', {}, r.target)] : null, r.summary ? [el('dt', {}, 'מה בדיוק'), el('dd', {}, r.summary)] : null, r.undone ? [el('dt', {}, 'מצב'), el('dd', {}, 'הפעולה בוטלה')] : null),
      el('details', {}, el('summary', { style: { cursor: 'pointer' } }, 'הנתונים המלאים'), el('pre', { class: 'log-json', dir: 'ltr' }, JSON.stringify({ לפני: r.before, אחרי: r.after }, null, 2)))),
    actions: [r.undoable ? button('ביטול הפעולה', () => { d.close(); undo(r); }, { variant: 'danger', iconName: 'undo' }) : null, button('סגירה', () => d.close(), { variant: 'quiet' })].filter(Boolean) });
  };
  const studentLink = r => (r.studentId ? el('a', { href: href(`/student/${encodeURIComponent(r.studentId)}`) }, r.student ?? r.studentId) : '');
  const COLS = {
    faults: [['מתי', r => hebrewDateTime(r.at)], ['חומרה', r => el('span', { class: `pill ${SEVERITY[r.severity][1]}` }, SEVERITY[r.severity][0])], ['תחום', r => FAULT_KIND[r.kind] ?? r.kind], ['מה קרה', r => r.summary],
      ['תלמיד', studentLink], ['משתמש', r => r.user ?? ''], ['מכשיר', r => r.device ?? ''], ['', r => (r.details ? button('פרטים', () => detail('פרטי התקלה', r.details), { variant: 'quiet', size: 'sm' }) : '')]],
    audit: [['מתי', r => hebrewDateTime(r.at)], ['משתמש', r => `${r.user}${r.role ? ` (${ROLES[r.role] ?? r.role})` : ''}`], ['פעולה', r => ACTIONS[r.action] ?? r.action], ['על מה', r => (r.entity === 'student' ? el('a', { href: href(`/student/${encodeURIComponent(r.entityId)}`) }, r.target) : r.target ?? '')],
      ['מה בדיוק', r => [r.summary ? el('span', { class: 'log-summary' }, r.summary) : null, r.undone ? el('span', { class: 'tag' }, 'בוטלה') : null]],
      ['מכשיר', r => r.device ?? ''], ['', r => el('div', { class: 'row-actions' },
        r.before || r.after ? button('פרטים', () => auditDetail(r), { variant: 'quiet', size: 'sm' }) : null,
        r.undoable ? button('ביטול הפעולה', () => undo(r), { variant: 'quiet', size: 'sm', iconName: 'undo' }) : null)]],
    logins: [['מתי', r => hebrewDateTime(r.at)], ['משתמש', r => (r.role ? r.user : r.after?.ident ? el('span', { class: 'ltr', dir: 'ltr' }, r.after.ident) : r.user)], ['תפקיד', r => ROLES[r.role] ?? ''],
      ['פעולה', r => ACTIONS[r.action] ?? r.action], ['פרטים', r => loginDetail(r)], ['מכשיר', r => r.device ?? 'דפדפן']],
    marks: [['שעת הלחיצה', r => hebrewDateTime(r.at)], ['תלמיד', studentLink], ['סדר', r => `${r.seder ?? ''} · ${r.dateHebrew}`], ['רישום', r => `${STATUS[r.status]?.label ?? (r.status === 'clear' ? 'ניקוי' : r.status)}${r.lateMinutes != null ? ` ${r.lateMinutes} דק׳` : ''}`],
      ['תוצאה', r => [el('span', { class: `pill ${r.outcome === 'applied' ? 'pill-present' : 'pill-absent'}` }, r.outcome === 'applied' ? 'התקבל' : 'נדחה'), r.restored ? el('span', { class: 'tag' }, r.restored > 1 ? `שוחזר ${r.restored} פעמים` : 'שוחזר') : null,
        r.restorable ? button(r.restored ? 'שחזור שוב' : 'שחזור', async () => { if (!(await confirmDialog({ title: 'שחזור רישום שנדחה', message: `הרישום של ${r.student ?? 'התלמיד'} (${r.seder ?? ''}, ${r.dateHebrew}) ייכנס למערכת כתיקון של צוות. הרישום המקורי נשאר ביומן.`, confirmLabel: 'שחזור' }))) return; try { await api('POST', '/api/marks/restore', { id: r.id }); toast('הרישום שוחזר'); load(true); } catch (err) { toast(err.message, { kind: 'error' }); } }, { variant: 'quiet', size: 'sm', iconName: 'undo' }) : null]], ['הערה', r => [r.source ? el('span', { class: 'tag', title: 'נרשם מרשימה בהודעה' }, { sms: 'בסמס', whatsapp: 'בוואטסאפ', assistant: 'דרך עוזר ה־AI', connector: 'דרך Claude / ChatGPT', app: 'מרשימה שהודבקה' }[r.source] ?? r.source) : null, /^text:/.test(r.reason ?? '') ? '' : decisionText(r.reason) ?? r.reason ?? '', r.afterDeclaration ? el('span', { class: 'tag', title: 'הרישום נעשה אחרי שהרושם חתם על "סיימתי לרשום"' }, 'אחרי ההצהרה') : null,
        // round 22: a mark that came through the Bluetooth mesh
        r.via ? el('span', { class: 'tag', title: 'הגיע דרך רשת הבלוטוס' }, relayedText({ device: r.device, via: r.via, delayMs: r.viaDelayMs })) : null]], ['רושם', r => r.user ?? ''], ['מכשיר', r => r.device ?? '']],
    messages: [['מתי', r => hebrewDateTime(r.at)], ['תלמיד', studentLink], ['ערוץ', r => `${r.channel === 'sms' ? 'סמס' : 'מייל'} · ${r.audience === 'student' ? 'תלמיד' : 'הורים'}`], ['אל', r => el('span', { class: 'ltr', dir: 'ltr' }, r.address)],
      ['מצב', r => el('span', { class: `pill ${MSG_STATUS[r.status]?.[1] ?? 'pill-none'}` }, MSG_STATUS[r.status]?.[0] ?? r.status)], ['שגיאה', r => r.error ?? ''], ['שולח', r => r.user ?? '']],
  };
  function drawExtra() {
    const opts = st.type === 'faults' ? ['severity', [['', 'כל החומרות'], ['error', 'חמורות'], ['warn', 'אזהרות'], ['info', 'לידיעה']]]
      : st.type === 'messages' ? ['status', [['', 'כל המצבים'], ['failed', 'נכשלו'], ['uncertain', 'לא ודאי'], ['sent', 'נשלחו']]]
      : st.type === 'marks' ? ['outcome', [['', 'כל התוצאות'], ['rejected', 'נדחו'], ['applied', 'התקבלו']]] : null;
    extraHost.replaceChildren(...(opts ? [select(opts[1], { value: st.extra, 'aria-label': 'סינון', onchange: e => { st.extra = e.target.value; load(); } })] : []));
    return opts?.[0];
  }
  function draw() {
    const cols = COLS[st.type];
    if (!rows.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState(st.type === 'faults' ? 'checkCircle' : 'search', st.type === 'faults' ? 'אין תקלות בטווח הזה' : 'אין רשומות להצגה', null))); return; }
    host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data log-table' },
      el('thead', {}, el('tr', {}, cols.map(c => el('th', { scope: 'col' }, c[0])))), el('tbody', {}, rows.map(r => el('tr', {}, cols.map(c => el('td', {}, c[1](r)))))))));
  }
  // עמודים ממוספרים במקום "רשומות נוספות": המסך נשאר במקום, ואפשר לבחור כמה רשומות בעמוד
  function drawPager(r) {
    const goPage = n => { st.page = n; return load(true); };
    const navBtn = (label, n, off) => { const b = button(label, () => goPage(n), { variant: 'quiet', size: 'sm' }); b.disabled = off; return b; };
    const sizeSel = select([20, 40, 60, 100, 200].map(n => [String(n), `${n} בעמוד`]), { value: String(st.size), 'aria-label': 'כמה רשומות בעמוד',
      onchange: e => { st.size = Number(e.target.value); savePref('logPageSize', st.size); st.page = 0; load(true); } });
    const pages = r.pages ?? (r.hasMore ? st.page + 2 : st.page + 1);
    const nums = [];
    for (let n = 0; n < pages; n++) if (n === 0 || n === pages - 1 || Math.abs(n - st.page) <= 2) nums.push(n);
    const items = [];
    nums.forEach((n, i) => {
      if (i && n - nums[i - 1] > 1) items.push(el('span', { class: 'pager-gap', 'aria-hidden': 'true' }, '…'));
      items.push(el('button', { type: 'button', class: 'pager-num', 'aria-current': n === st.page ? 'page' : null, 'aria-label': `עמוד ${n + 1}`, onclick: () => goPage(n) }, String(n + 1)));
    });
    moreHost.replaceChildren(el('nav', { class: 'pager', 'aria-label': 'עמודים' },
      navBtn('הקודם', st.page - 1, st.page === 0), ...items,
      navBtn('הבא', st.page + 1, r.pages != null ? st.page >= r.pages - 1 : !r.hasMore),
      sizeSel, r.total != null ? el('span', { class: 'muted pager-total' }, `${r.total.toLocaleString('he-IL')} רשומות`) : null));
  }
  async function load(keepPage = false) {
    const key = drawExtra();
    if (!keepPage) st.page = 0;
    // הגובה נשמר בזמן ההחלפה, כדי שהמסך לא יקפוץ לראש העמוד
    host.style.minHeight = rows.length ? `${host.offsetHeight}px` : '';
    if (!rows.length) host.replaceChildren(el('div', { class: 'card' }, skeleton(6)));
    setParams({ type: st.type, q: st.q, from: st.from, to: st.to, order: st.order === 'newest' ? null : st.order, f: st.extra, p: st.page ? st.page + 1 : null });
    try {
      const r = await api('GET', href('/api/logs', { type: st.type, q: st.q, from: st.from, to: st.to, order: st.order, page: st.page, size: st.size, ...(key && st.extra ? { [key]: st.extra } : {}) }));
      rows = r.rows;
      draw();
      drawPager(r);
      host.style.minHeight = '';
      if (keepPage && host.getBoundingClientRect().top < 0) host.scrollIntoView({ block: 'start' });
    } catch (err) { host.style.minHeight = ''; host.replaceChildren(el('div', { class: 'card' }, emptyState('alert', 'לא הצלחנו לטעון את היומן', err.message, button('נסה שוב', () => load(true), { variant: 'primary' })))); }
  }
  let timer = null;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = q.value.trim(); load(); }, 350); });
  drawTabs();
  body.append(typeTabs,
    el('div', { class: 'card' }, el('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
      el('div', { class: 'toolbar' }, el('div', { class: 'search search-wide' }, icon('search'), q), extraHost, order,
        ctx.can('export') ? button('ייצוא', () => exportRows(`יומן ${LOG_TYPES.find(t => t[0] === st.type)[1]}.csv`, [COLS[st.type].filter(c => c[0]).map(c => c[0]),
          ...rows.map(r => COLS[st.type].filter(c => c[0]).map(c => { const v = c[1](r); return v instanceof Node ? v.textContent : v; }))]), { iconName: 'download' }) : null),
      el('div', { class: 'range-row' }, el('div', { class: 'range-field' }, el('span', { class: 'range-label' }, 'מתאריך'), from), el('div', { class: 'range-field' }, el('span', { class: 'range-label' }, 'עד תאריך'), to)),
      st.type === 'faults' ? el('p', { class: 'field-hint', style: { margin: 0 } }, 'כל חריגה מוכרעת אוטומטית: הרישום מתקבל או נדחה לפי הכללים, והרושם מקבל על כך הודעה במכשיר. הרשימה כאן היא לתיעוד בלבד, ואין בה מה לאשר.') : null)),
    host, moreHost);
  await load(true);
}
