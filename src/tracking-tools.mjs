// רשימות מעקב בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
// הכל עובר דרך הנתיבים של src/tracking.mjs, ולכן אותן בדיקות הרשאה ואותו יומן כמו במסכים.
// ב־MCP פעולות כתיבה מתבצעות מיד (ההחלטה אצל Claude / ChatGPT לפי readOnlyHint / destructiveHint). בעוזר הפנימי כל שינוי הוא הצעה שהמשתמש מאשר בכרטיס.
import { can } from './permissions.mjs';
import { trackingModule } from './tracking.mjs';
import { scheduleText, KIND_LABEL } from '../public/tracking-shared.mjs';

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const ids = description => ({ type: 'array', items: { type: 'string' }, description });
const CH = { type: 'array', items: { type: 'string', enum: ['email', 'sms', 'whatsapp'] }, description: 'ערוצים נוספים מלבד ההודעה במערכת: email, sms, whatsapp. ריק = רק במערכת' };
const KIND = s('מה לשלוח: summary = סיכום הנוכחות של כל התלמידים ברשימה · absent_day = רק אם מישהו לא נכח יום שלם בלי אישור · improved = רק אם מישהו נכח ביותר מ־min סדרים ביום · filter = רק אם מישהו מתאים לכלל (filter)',
  { enum: ['summary', 'absent_day', 'improved', 'filter'] });
const SCHEDULE = obj({ every: s('daily = בימים שנבחרו · weekly = פעם בשבוע', { enum: ['daily', 'weekly'] }), days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'ימים בשבוע, 0 = ראשון. ברירת מחדל: ראשון עד שישי' },
  times: { type: 'array', items: { type: 'string' }, description: 'שעה אחת או כמה (HH:MM, שעון ניו יורק)' } });
const OPTIONS = obj({ span: s('על איזו תקופה: day = היום של ההתראה, yesterday = אתמול, week = 7 הימים האחרונים (רק בסיכום)', { enum: ['day', 'yesterday', 'week'] }), min: { type: 'integer', minimum: 0, maximum: 20, description: 'ב־improved: יותר מכמה סדרים' },
  filter: { type: 'object', description: 'ב־filter: עץ הסינון המתקדם { op: and|or, rules: [{ field, cmp, value, value2, values, period }] }' }, order: s('סדר התלמידים בסיכום: name = לפי שם, worst = החלשים קודם', { enum: ['name', 'worst'] }),
  onlyNew: { type: 'boolean', description: 'רק תלמידים שלא הופיעו בפעם הקודמת' } });

const briefAlert = a => ({ id: a.id, kind: a.kind, what: a.text, schedule: a.scheduleText, channels: ['במערכת', ...a.channels], to: a.userName, active: a.active, nextRunAt: a.nextRunAt, lastResult: a.lastResult ?? undefined });
const briefSheet = sh => ({ id: sh.id, kind: sh.kind === 'fixed' ? 'fixed (קבוע)' : 'dynamic (דינמי)', title: sh.title, url: sh.url, students: sh.students, lastSync: sh.lastSync, lastError: sh.lastError ?? undefined, settings: sh.kind === 'dynamic' ? sh.settings : undefined });
const briefList = l => ({ id: l.id, title: l.title, note: l.note ?? undefined, owner: l.ownerName, mine: l.mine, access: l.access, students: l.count, hiddenStudents: l.hidden || undefined, absentToday: l.absentToday,
  sharedWith: l.shares.map(x => `${x.name}${x.edit ? ' (עריכה)' : ''}`), alerts: l.alerts.map(briefAlert), sheets: l.sheets.map(briefSheet) });
const briefMember = m => ({ id: m.id, name: m.name, group: m.group, yeshiva: m.yeshiva, note: m.note ?? undefined, today: m.today.map(t => `${t.name}: ${{ P: 'נוכח', L: `איחור${t.minutes != null ? ` ${t.minutes} דק׳` : ''}`, A: 'חסר', R: 'באישור', '-': 'לא התקיים רישום' }[t.code] ?? '—'}`).join(', '),
  week: m.week.actual == null ? null : `${Math.round(m.week.actual * 100)}%`, year: m.year?.primary ?? null, absentStreak: m.streak || undefined, otherLists: m.lists.map(l => l.title) });

/** הכלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs: perm, write, destructive, idempotent */
export function trackingMcpTools() {
  return [
    { name: 'tracking_lists', title: 'רשימות המעקב', description: 'רשימות המעקב (תלמידים שמשגיח מסמן "למעקב"): שם, של מי, כמה תלמידים, כמה לא נכחו היום באף סדר, ההתראות (מה, מתי, באיזה ערוץ) והגיליונות (קישורים). מנהל: owner = all (כל הרשימות) או מזהה משתמש.',
      perm: 'students.view_full', input: obj({ owner: s('all / me / מזהה משתמש (רק למנהל)') }),
      run: async (a, api) => { const r = await api.call('GET /api/tracking', { query: { owner: a.owner } }); return { lists: r.lists.map(briefList), staff: r.staff ?? undefined }; } },
    { name: 'tracking_list_get', title: 'רשימת מעקב', description: 'רשימת מעקב אחת: כל התלמידים עם הנוכחות שלהם היום (סדר־סדר), אחוז השבוע ומתחילת השנה, רצף חיסורים, והערה למה במעקב; ההתראות, הגיליונות, ו־20 ההודעות האחרונות שנשלחו.',
      perm: 'students.view_full', input: obj({ id: { type: 'integer', description: 'מזהה הרשימה (מ־tracking_lists)' } }, ['id']),
      run: async (a, api) => { const r = await api.call('GET /api/tracking/list', { query: { id: a.id } }); return { list: briefList(r.list), students: r.members.map(briefMember), sent: r.sent.slice(0, 20).map(x => ({ at: x.createdAt, title: x.title, body: x.body, heldForShabbat: x.held || undefined })) }; } },
    { name: 'tracking_list_save', title: 'יצירה או עדכון של רשימת מעקב', description: 'רשימת מעקב חדשה (בלי id) או עדכון (עם id; שולחים רק מה שמשתנה). studentIds: תלמידים להוסיף ביצירה. ownerId: של מי הרשימה (רק מנהל יכול ליצור למשגיח אחר). shares: עם מי לשתף [{ userId, edit }].',
      perm: 'students.view_full', write: true,
      input: obj({ id: { type: 'integer' }, title: s('שם הרשימה, למשל "נוכחות חלשה בחסידות בוקר"'), note: s('הערה'), ownerId: s('מזהה המשגיח שהרשימה שלו'), studentIds: ids('תלמידים להוסיף (ביצירה)'), memberNote: s('למה התלמידים במעקב (ביצירה)'),
        shares: { type: 'array', items: obj({ userId: s('מזהה משתמש'), edit: { type: 'boolean' } }, ['userId']) } }),
      run: (a, api) => api.call('POST /api/tracking/save', { body: a }) },
    { name: 'tracking_list_delete', title: 'מחיקת רשימת מעקב', description: 'מחיקה של רשימת מעקב עם ההתראות שלה. הגיליונות שלה מפסיקים להתעדכן (הקבצים נשארים ב־Drive). רק מי שהרשימה שלו, או מנהל.',
      perm: 'students.view_full', write: true, destructive: true, idempotent: true, input: obj({ id: { type: 'integer' } }, ['id']),
      run: (a, api) => api.call('POST /api/tracking/delete', { body: { id: a.id } }) },
    { name: 'tracking_members', title: 'הוספה והסרה של תלמידים ברשימת מעקב', description: 'add: תלמידים להוסיף · remove: תלמידים להסיר · note: למה במעקב (לתלמידים שנוספים) · notes: { studentId: הערה } לעדכון הערות.',
      perm: 'students.view_full', write: true, idempotent: true,
      input: obj({ id: { type: 'integer', description: 'מזהה הרשימה' }, add: ids('מזהי תלמידים להוספה'), remove: ids('מזהי תלמידים להסרה'), note: s('הערה לתלמידים שנוספים'), notes: { type: 'object', description: '{ studentId: הערה }' } }, ['id']),
      run: (a, api) => api.call('POST /api/tracking/members', { body: a }) },
    { name: 'tracking_alert_save', title: 'התראה לרשימת מעקב', description: 'הוספה (בלי id, עם listId) או עדכון (עם id) של התראה לרשימה: מה לשלוח (kind), מתי (schedule, שעון ניו יורק; בשבת וביום טוב לא נשלח, ומה שהגיע זמנו נשלח במוצאי שבת / יום טוב), באיזה ערוץ (channels), ולמי (userId; ברירת מחדל: אני).',
      perm: 'students.view_full', write: true,
      input: obj({ id: { type: 'integer' }, listId: { type: 'integer' }, kind: KIND, title: s('שם ההתראה (לא חובה)'), options: OPTIONS, schedule: SCHEDULE, channels: CH, userId: s('מי מקבל (מי שהרשימה שלו או ששותף בה)'), active: { type: 'boolean' } }),
      run: (a, api) => api.call('POST /api/tracking/alerts/save', { body: a }) },
    { name: 'tracking_alert_delete', title: 'מחיקת התראה של רשימת מעקב', description: 'מחיקה של התראה אחת של רשימת מעקב (id מ־tracking_lists או tracking_list_get). הרשימה והתלמידים שבה נשארים.', perm: 'students.view_full', write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/tracking/alerts/delete', { body: { id: a.id } }) },
    { name: 'tracking_preview', title: 'נוסח ההודעה של רשימת מעקב', description: 'הנוסח של הודעה על רשימה, בלי לשלוח: סיכום הנוכחות של כולם, מי לא נכח יום שלם, מי נכח ביותר מ־X סדרים, או מי מתאים לכלל.',
      perm: 'students.view_full', input: obj({ listId: { type: 'integer' }, kind: KIND, options: OPTIONS }, ['listId']),
      run: (a, api) => api.call('POST /api/tracking/preview', { body: a }) },
    { name: 'tracking_run_now', title: 'שליחת סיכום של רשימת מעקב עכשיו', description: 'שולח עכשיו: alertId = התראה קיימת (בערוצים שלה, אל המקבל שלה), או בלי alertId: הודעה אליי על הרשימה (ברירת מחדל: סיכום הנוכחות של היום, במערכת; channels להוספת מייל / סמס / וואטסאפ).',
      perm: 'students.view_full', write: true, openWorld: true,
      input: obj({ listId: { type: 'integer' }, alertId: { type: 'integer' }, kind: KIND, options: OPTIONS, channels: CH }),
      run: (a, api) => api.call('POST /api/tracking/run', { body: a }) },
    { name: 'tracking_sheets', title: 'הגיליונות של רשימת מעקב', description: 'הקישורים לגיליונות Google של רשימה: הגיליון הקבוע (כל התלמידים) והגיליונות הדינמיים (עם הגדרות), מתי התעדכנו ואם הייתה תקלה.',
      perm: 'students.view_full', input: obj({ listId: { type: 'integer' } }, ['listId']),
      run: async (a, api) => { const r = await api.call('GET /api/tracking/list', { query: { id: a.listId } }); return { list: r.list.title, sheets: r.list.sheets.map(briefSheet) }; } },
    { name: 'tracking_sheet_create', title: 'גיליון Google לרשימת מעקב', description: 'יצירת גיליון שמתעדכן לבד: kind = fixed (הגיליון הקבוע, כל התלמידים) או dynamic (עם הגדרות: settings.students = רק חלק מהתלמידים, settings.filter = כלל מהסינון, settings.columns, settings.days = ימים בלשונית היומית).',
      perm: 'export', write: true, openWorld: true,
      input: obj({ listId: { type: 'integer' }, kind: s('סוג', { enum: ['fixed', 'dynamic'] }), title: s('שם הגיליון'), settings: { type: 'object', description: '{ students: [ids], filter, columns: [yeshiva, group, today, week, lastweek, month, days30, year, streak, absentDays, sedarim, since, sinceSedarim, note, lists, phone], days, sort: name|worst|group, since: YYYY-MM-DD (the start date of the columns since and sinceSedarim: attendance since that date, overall and per seder) }' } }, ['listId']),
      run: (a, api) => api.call('POST /api/tracking/sheets/create', { body: a }) },
  ];
}

/** הכלים לעוזר הפנימי (toolset ב־src/ai.mjs): קריאה ישירה, ושינויים כהצעה לאישור */
export function trackingAiTools({ db, me, propose, nameOf }) {
  if (!can(me, 'students.view_full')) return [];
  // קריאה דרך אותם נתיבים (בלי שליחה: שליחה ושמירה עוברות דרך הכרטיס, שמבצע את הנתיב של השרת עצמו אחרי האישור)
  let mod = null;
  const local = () => (mod ??= trackingModule({ db, reminders: { notice: async () => null, fireDue: async () => 0 } }));
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return local().routes[key]({ me, url, body });
  };
  const names = async list => { const out = []; for (const id of list.slice(0, 6)) out.push((await nameOf(id)) ?? id); return list.length > 6 ? `${out.join(', ')} ועוד ${list.length - 6}` : out.join(', '); };
  const tools = [{
    name: 'tracking_lists', label: () => 'בודק את רשימות המעקב',
    description: 'רשימות המעקב שהמשתמש רואה (שלו, ששותפו איתו, ולמנהל: של כולם עם owner: all). עם list_id: התלמידים ברשימה והנוכחות שלהם היום, השבוע ומתחילת השנה, ההתראות והגיליונות.',
    input_schema: { type: 'object', properties: { list_id: { type: 'integer' }, owner: { type: 'string' } } },
    run: async input => {
      if (input.list_id) { const r = await call('GET /api/tracking/list', { query: { id: input.list_id } }); return { list: briefList(r.list), students: r.members.map(briefMember) }; }
      return { lists: (await call('GET /api/tracking', { query: { owner: input.owner } })).lists.map(briefList) };
    },
  }, {
    name: 'tracking_message_preview', label: () => 'מכין את סיכום רשימת המעקב',
    description: 'הנוסח של הודעה על רשימת מעקב (בלי לשלוח): kind = summary (סיכום של כולם) / absent_day / improved (עם min) / filter. span: day / yesterday / week.',
    input_schema: { type: 'object', properties: { list_id: { type: 'integer' }, kind: { type: 'string', enum: ['summary', 'absent_day', 'improved', 'filter'] }, span: { type: 'string', enum: ['day', 'yesterday', 'week'] }, min: { type: 'integer' } }, required: ['list_id'] },
    run: input => call('POST /api/tracking/preview', { body: { listId: input.list_id, kind: input.kind, options: { span: input.span, min: input.min } } }),
  }];
  if (!propose) return tools;
  tools.push({
    name: 'propose_tracking_list', label: () => 'מכין רשימת מעקב לאישורך',
    description: 'הצעה ליצור רשימת מעקב חדשה עם תלמידים (student_ids), או להוסיף / להסיר תלמידים מרשימה קיימת (list_id עם add / remove). לא נשמר דבר עד שהמשתמש מאשר בכרטיס. owner_id: רק למנהל, ליצירה למשגיח אחר.',
    input_schema: { type: 'object', properties: { list_id: { type: 'integer' }, title: { type: 'string' }, note: { type: 'string' }, owner_id: { type: 'string' }, student_ids: { type: 'array', items: { type: 'string' } },
      add: { type: 'array', items: { type: 'string' } }, remove: { type: 'array', items: { type: 'string' } } } },
    run: async input => {
      if (input.list_id) {
        const r = await call('GET /api/tracking/list', { query: { id: input.list_id } });
        const add = (input.add ?? []).map(String), remove = (input.remove ?? []).map(String);
        if (!add.length && !remove.length) throw new Error('צריך add או remove');
        return propose('tracking', { route: 'POST /api/tracking/members', body: { id: r.list.id, add, remove } },
          { title: 'עדכון רשימת מעקב', icon: 'eye', to: r.list.title, fields: [...(add.length ? [['להוסיף', await names(add)]] : []), ...(remove.length ? [['להסיר', await names(remove)]] : [])], confirm: 'מאשר ומעדכן' });
      }
      const title = String(input.title ?? '').trim().slice(0, 120);
      if (!title) throw new Error('צריך שם לרשימה');
      const studentIds = (input.student_ids ?? []).map(String);
      return propose('tracking', { route: 'POST /api/tracking/save', body: { title, note: input.note || undefined, ownerId: input.owner_id || undefined, studentIds } },
        { title: 'רשימת מעקב חדשה', icon: 'eye', to: title, fields: [['תלמידים', studentIds.length ? await names(studentIds) : 'בלי תלמידים בינתיים'], ...(input.note ? [['הערה', String(input.note)]] : [])], confirm: 'מאשר ויוצר' });
    },
  }, {
    name: 'propose_tracking_alert', label: () => 'מכין התראה לרשימת המעקב לאישורך',
    description: 'הצעה להוסיף התראה לרשימת מעקב: kind (summary / absent_day / improved עם min / filter עם filter), times (HH:MM, שעון ניו יורק), days (0 = ראשון), channels (email / sms / whatsapp). לא נשמר דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { list_id: { type: 'integer' }, kind: { type: 'string', enum: ['summary', 'absent_day', 'improved', 'filter'] }, min: { type: 'integer' }, filter: { type: 'object' }, span: { type: 'string', enum: ['day', 'yesterday', 'week'] },
      every: { type: 'string', enum: ['daily', 'weekly'] }, times: { type: 'array', items: { type: 'string' } }, days: { type: 'array', items: { type: 'integer' } }, channels: { type: 'array', items: { type: 'string', enum: ['email', 'sms', 'whatsapp'] } } }, required: ['list_id', 'kind'] },
    run: async input => {
      const r = await call('GET /api/tracking/list', { query: { id: input.list_id } });
      const schedule = { every: input.every, times: input.times, days: input.days };
      const body = { listId: r.list.id, kind: input.kind, options: { min: input.min, filter: input.filter, span: input.span }, schedule, channels: input.channels ?? [] };
      const LABEL = { email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ' };
      return propose('tracking_alert', { route: 'POST /api/tracking/alerts/save', body },
        { title: 'התראה לרשימת מעקב', icon: 'bell', to: r.list.title, fields: [['מה', input.kind === 'improved' ? `מי שנכח ביותר מ־${input.min ?? 3} סדרים` : KIND_LABEL[input.kind] ?? input.kind], ['מתי', scheduleText(schedule)],
          ['איך', ['במערכת', ...(input.channels ?? []).map(c => LABEL[c])].join(', ')]], confirm: 'מאשר וקובע' });
    },
  }, {
    name: 'propose_tracking_send', label: () => 'מכין שליחה של סיכום המעקב לאישורך',
    description: 'הצעה לשלוח עכשיו הודעה על רשימת מעקב למשתמש עצמו (במערכת, ובערוצים שנבחרו). kind ברירת מחדל: summary.',
    input_schema: { type: 'object', properties: { list_id: { type: 'integer' }, kind: { type: 'string', enum: ['summary', 'absent_day', 'improved', 'filter'] }, span: { type: 'string', enum: ['day', 'yesterday', 'week'] }, min: { type: 'integer' },
      channels: { type: 'array', items: { type: 'string', enum: ['email', 'sms', 'whatsapp'] } } }, required: ['list_id'] },
    run: async input => {
      const p = await call('POST /api/tracking/preview', { body: { listId: input.list_id, kind: input.kind, options: { span: input.span, min: input.min } } });
      return propose('tracking_send', { route: 'POST /api/tracking/run', body: { listId: input.list_id, kind: input.kind, options: { span: input.span, min: input.min }, channels: input.channels ?? [] } },
        { title: p.title ?? 'סיכום רשימת מעקב', icon: 'send', to: 'לעצמך', fields: [['איך', ['במערכת', ...(input.channels ?? [])].join(', ')]], text: p.body ?? 'אין מה לדווח', confirm: 'שלח' });
    },
  });
  return tools;
}
