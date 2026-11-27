// Scheduled sends (task 4.13, stage 1) in the internal assistant (src/ai.mjs) and in MCP (src/mcp.mjs): the list, edit, cancel,
// send now, duplicate and the settings, through the same routes as the screens (src/send-queue.mjs) and with the same permissions.
// Scheduling itself is a field (send_at / sendAt) of the send tools: the assistant's propose_message, MCP's messages_send, sms_reply,
// wa_send and mail_send. A time is New York wall time "YYYY-MM-DDTHH:mm".
import { randomUUID } from 'node:crypto';
import { can } from './permissions.mjs';
import { getSetting } from './store.mjs';
import { nyWallTime, checkSendAt, whenLabel } from './staff-messaging.mjs';
import { cleanScheduleSettings } from './send-queue.mjs';
import { restAt } from './tracking-core.mjs';

/** the rules for the model on times (the bot's rules, src/staff-tools/messages.mjs): written once, used by both */
export const SCHEDULE_RULES = 'תזמון: רק כשהמשתמש ביקש במפורש לתזמן או נתן מועד עתידי ("מחר בשלוש", "ביום ראשון ב־9"); בלי בקשה כזו: שליחה מיידית. השעה תמיד בשעון ניו יורק: "מחר בשלוש" = מחר 15:00 שעון ניו יורק. שעה שכבר עברה היום: שאל לאיזה יום, ואף פעם אל תגלגל למחר בשקט ואל תשלח עכשיו. הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון.';

/** who may see scheduled messages at all: whoever may send in some channel */
const mayUse = me => can(me, 'messages.send') || can(me, 'mail.send');
/** a time from the model: New York wall time; checked ahead (a minute) and not too far (the settings) */
export async function scheduleTime(db, raw, now = new Date()) {
  const at = nyWallTime(raw);
  const s = cleanScheduleSettings(await getSetting(db, 'scheduled_sends', {}));
  checkSendAt(at, { now, days: s.maxDays });
  return { at, label: whenLabel(at), shabbat: restAt(at) };
}
/** the line of a card for a time on Shabbat or Yom Tov (the user's decision: it goes out then, as chosen) */
export const SHABBAT_LINE = 'יישלח בשבת (או ביום טוב), בדיוק במועד שנבחר.';

/** the request of a scheduled message with a new text / subject (the route checks it all again) */
export function editedBody(item, { text = null, subject = null } = {}) {
  const body = { ...(item.request?.body ?? {}) };
  const t = typeof text === 'string' && text.trim() ? text.trim() : null;
  const s = typeof subject === 'string' && subject.trim() ? subject.trim() : null;
  if (item.item.channel === 'bulk') { if (t) body.body = t; if (s) body.subject = s; return body; }
  if (t) { body.text = t; delete body.html; }          // a new text goes as plain text (the HTML would no longer match it)
  if (s && item.item.channel === 'email') body.subject = s;
  return body;
}
const short = i => ({ id: i.id, when: i.when, sendAtNy: i.sendAtNy, channel: i.channelLabel, to: i.summary, text: i.preview, recipients: i.recipients, status: i.statusLabel,
  ...(i.error ? { error: i.error } : {}), ...(i.skipped?.length ? { skipped: i.skipped } : {}), by: i.mine ? undefined : i.byName, source: i.sourceLabel, frozenNote: i.frozenNote,
  ...(i.shabbat ? { shabbat: i.shabbat.note } : {}), canEdit: i.canEdit, canCancel: i.canCancel, canSendNow: i.canSendNow });

/** MCP: every route of the queue as a tool (perm: any one of the list is enough) */
export function scheduleMcpTools() {
  const SEND = ['messages.send', 'mail.send'];
  const at = { type: 'string', description: 'מועד בשעון ניו יורק, YYYY-MM-DDTHH:mm. לפחות דקה קדימה ועד המספר שבהגדרות (ברירת מחדל 90 יום).', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$' };
  const id = { type: 'integer', description: 'מזהה ההודעה המתוזמנת (מ־scheduled_list)' };
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  return [
    { name: 'scheduled_list', title: 'הודעות מתוזמנות', description: 'ההודעות המתוזמנות בכל הערוצים (סמס, וואטסאפ, מייל, הודעות לרבים), מכל מקום שתוזמנו (מסך, עוזר, MCP, בוט). כל משתמש רואה את שלו; אדמין ומנהל רואים את כולן (scope: mine לשלו בלבד). history: true מוסיף את מה שנשלח, נכשל, בוטל או לא נשלח בזמן ב־30 הימים האחרונים. השעות בשעון ניו יורק. כולל גם את התור של איבנט לקבוצות (לקריאה בלבד; מבטלים במסך של איבנט).', perm: SEND,
      input: obj({ scope: { type: 'string', enum: ['mine', 'all'] }, channel: { type: 'string', enum: ['sms', 'whatsapp', 'email', 'bulk'] }, studentId: { type: 'string', description: 'רק הודעות לתלמיד הזה או להוריו' }, history: { type: 'boolean' } }),
      run: (a, api) => api.call('GET /api/scheduled-sends', { query: { scope: a.scope, channel: a.channel, student: a.studentId, history: a.history ? '1' : undefined } }) },
    { name: 'scheduled_get', title: 'הודעה מתוזמנת', description: 'הודעה מתוזמנת אחת במלואה: הבקשה כפי שתוזמנה (route ו־body), הנמענים כפי שנלקחו ברגע התזמון, המצב, הקבצים המצורפים ומי דולג.', perm: SEND,
      input: obj({ id }, ['id']), run: (a, api) => api.call('GET /api/scheduled-sends/item', { query: { id: a.id } }) },
    { name: 'scheduled_update', title: 'עריכת הודעה מתוזמנת', description: 'עריכה של הודעה מתוזמנת: מועד (send_at), נוסח (text) ונושא (subject, במייל ובהודעה לרבים). רק מי שתזמן אותה, ורק כל עוד היא ממתינה. ההודעה נבדקת שוב במלואה, והנמענים והשדות האישיים נלקחים מחדש ברגע העריכה. body: לשינוי מתקדם, כל גוף הבקשה (כמו בכלי השליחה), במקום text ו־subject.', perm: SEND, write: true, openWorld: true,
      input: obj({ id, send_at: at, text: { type: 'string' }, subject: { type: 'string' }, body: { type: 'object' } }, ['id']),
      run: async (a, api) => {
        let body;
        if (a.body) body = a.body;
        else if (a.text || a.subject) body = editedBody(await api.call('GET /api/scheduled-sends/item', { query: { id: a.id } }), { text: a.text, subject: a.subject });
        return api.call('POST /api/scheduled-sends/update', { body: { id: a.id, ...(a.send_at ? { sendAt: a.send_at } : {}), ...(body ? { body } : {}) } });
      } },
    { name: 'scheduled_cancel', title: 'ביטול הודעה מתוזמנת', description: 'ביטול הודעה מתוזמנת שעוד לא נשלחה (או שלא נשלחה בזמן). מי שתזמן, אדמין ומנהל.', perm: SEND, write: true, destructive: true, idempotent: true,
      input: obj({ id }, ['id']), run: (a, api) => api.call('POST /api/scheduled-sends/cancel', { body: { id: a.id } }) },
    { name: 'scheduled_send_now', title: 'שליחה עכשיו של הודעה מתוזמנת', description: 'שליחה מיידית של הודעה מתוזמנת (גם של הודעה שלא נשלחה בזמן). מי שתזמן, אדמין ומנהל. ההודעה יוצאת בשם מי שתזמן ובהרשאות שלו.', perm: SEND, write: true, openWorld: true,
      input: obj({ id }, ['id']), run: (a, api) => api.call('POST /api/scheduled-sends/send-now', { body: { id: a.id } }) },
    { name: 'scheduled_duplicate', title: 'שכפול הודעה מתוזמנת', description: 'עותק של הודעה מתוזמנת כהודעה חדשה של המשתמש (נבדקת בהרשאות שלו), למועד send_at (או לאותו מועד, אם הוא עוד לפנינו). המקורית לא משתנה.', perm: SEND, write: true, openWorld: true,
      input: obj({ id, send_at: at, idempotencyKey: { type: 'string', description: 'מזהה ייחודי (UUID) לעותק' } }, ['id']),
      run: (a, api) => api.call('POST /api/scheduled-sends/duplicate', { body: { id: a.id, ...(a.send_at ? { sendAt: a.send_at } : {}), idempotencyKey: a.idempotencyKey ?? randomUUID() } }) },
    { name: 'scheduled_settings_get', title: 'הגדרות התזמון', description: 'כמה דקות איחור מותר (lateMinutes; יותר מזה ההודעה לא נשלחת ומי שתזמן מקבל הודעה) וכמה ימים קדימה אפשר לתזמן (maxDays).', perm: SEND,
      input: obj({}), run: (_a, api) => api.call('GET /api/scheduled-sends/settings') },
    { name: 'scheduled_settings_save', title: 'שינוי הגדרות התזמון', description: 'lateMinutes (1 עד 1440) ו־maxDays (1 עד 365). שדה שלא נשלח לא משתנה.', perm: 'settings.manage', write: true, destructive: true, idempotent: true,
      input: obj({ lateMinutes: { type: 'integer', minimum: 1, maximum: 1440 }, maxDays: { type: 'integer', minimum: 1, maximum: 365 } }),
      run: (a, api) => api.call('POST /api/scheduled-sends/settings', { body: a }) },
  ];
}

/**
 * The internal assistant: the list (read), and cards for edit, cancel, send now, duplicate and the settings. Each card runs the
 * screen's route with the user's own permission when he approves it.
 */
export function scheduleAiTools({ db, me, propose, routes, now = () => new Date() }) {
  if (!routes?.['GET /api/scheduled-sends'] || !mayUse(me)) return [];
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL(`http://local${key.split(' ')[1]}`);
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body, req: { headers: {} }, res: null, ip: 'ai' });
  };
  const item = async id => call('GET /api/scheduled-sends/item', { query: { id } });
  const tools = [{
    name: 'scheduled_messages', label: () => 'בודק את ההודעות המתוזמנות',
    description: `ההודעות המתוזמנות (סמס, וואטסאפ, מייל, הודעות לרבים), עם המזהה, המועד בשעון ניו יורק, המצב ומה מותר (עריכה, ביטול, שליחה עכשיו). המשתמש רואה את שלו; אדמין ומנהל את כולן. history: גם מה שנשלח או בוטל ב־30 הימים האחרונים. student_id: רק הודעות לתלמיד הזה ולהוריו.`,
    input_schema: { type: 'object', properties: { history: { type: 'boolean' }, student_id: { type: 'string' }, mine: { type: 'boolean', description: 'רק שלו (לאדמין ומנהל)' } } },
    run: async input => {
      const r = await call('GET /api/scheduled-sends', { query: { history: input.history ? '1' : undefined, student: input.student_id, scope: input.mine ? 'mine' : undefined } });
      return { items: r.items.slice(0, 60).map(short), total: r.items.length, settings: r.settings, timeZone: 'שעון ניו יורק', evant: r.evant?.length ? r.evant.slice(0, 10) : undefined, evantLink: r.evant?.length ? r.link : undefined };
    },
  }];
  if (!propose) return tools;
  const cardOf = (i, extra = []) => [['מתי', i.when], ['ערוץ', i.channelLabel], ...(i.mine ? [] : [['תוזמנה על ידי', i.byName]]), ...extra];
  tools.push({
    name: 'propose_scheduled_edit', label: () => 'מכין עריכה של הודעה מתוזמנת לאישורך',
    description: `הצעה לערוך הודעה מתוזמנת שלו (id מ־scheduled_messages): מועד חדש (send_at, שעון ניו יורק YYYY-MM-DDTHH:mm), נוסח חדש (text) או נושא (subject, במייל ובהודעה לרבים). רק מי שתזמן אותה, ורק כל עוד היא ממתינה. לא משתנה דבר עד שהמשתמש מאשר. ${SCHEDULE_RULES}`,
    input_schema: { type: 'object', properties: { id: { type: 'integer' }, send_at: { type: 'string' }, text: { type: 'string' }, subject: { type: 'string' } }, required: ['id'] },
    run: async input => {
      const it = await item(input.id);
      if (!it.item.canEdit) throw new Error(it.item.mine ? `ההודעה ${it.item.statusLabel}, ואי אפשר לערוך אותה.` : 'רק מי שתזמן את ההודעה יכול לערוך אותה (היא נשלחת בשמו). אפשר לשכפל אותה כהודעה שלך ולבטל את המקורית.');
      const when = input.send_at ? await scheduleTime(db, input.send_at, now()) : null;
      const changedText = typeof input.text === 'string' && input.text.trim() ? input.text.trim() : null;
      const changedSubject = typeof input.subject === 'string' && input.subject.trim() ? input.subject.trim() : null;
      if (!when && !changedText && !changedSubject) throw new Error('לא נבחר שינוי: מועד (send_at), נוסח (text) או נושא (subject).');
      const body = changedText || changedSubject ? editedBody(it, { text: changedText, subject: changedSubject }) : null;
      return propose('scheduled_edit', { route: 'POST /api/scheduled-sends/update', body: { id: it.item.id, ...(when ? { sendAt: input.send_at } : {}), ...(body ? { body } : {}) } },
        { title: 'עריכת הודעה מתוזמנת', icon: 'edit', to: it.item.summary,
          fields: [['מתי', when ? `${when.label} (במקום ${it.item.when})` : it.item.when], ...(changedSubject ? [['נושא', changedSubject]] : []), ...(when?.shabbat ? [['שבת', SHABBAT_LINE]] : []),
            ['הנתונים', 'הנמענים, הכתובות והשדות האישיים יילקחו מחדש ברגע העריכה']],
          ...(changedText ? { text: changedText } : {}), confirm: 'מאשר ושומר', doneText: 'ההודעה המתוזמנת עודכנה' });
    },
  });
  tools.push({
    name: 'propose_scheduled_cancel', label: () => 'מכין ביטול של הודעה מתוזמנת לאישורך',
    description: 'הצעה לבטל הודעה מתוזמנת שעוד לא נשלחה (id מ־scheduled_messages). מי שתזמן, אדמין ומנהל. לא מבוטל דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async input => {
      const it = (await item(input.id)).item;
      if (!it.canCancel) throw new Error(`ההודעה ${it.statusLabel}, ואין מה לבטל.`);
      return propose('scheduled_cancel', { route: 'POST /api/scheduled-sends/cancel', body: { id: it.id } },
        { title: 'ביטול הודעה מתוזמנת', icon: 'x', to: it.summary, fields: cardOf(it), ...(it.preview ? { text: it.preview } : {}), confirm: 'מאשר ומבטל', doneText: 'ההודעה המתוזמנת בוטלה' });
    },
  });
  tools.push({
    name: 'propose_scheduled_send_now', label: () => 'מכין שליחה מיידית של הודעה מתוזמנת לאישורך',
    description: 'הצעה לשלוח עכשיו הודעה מתוזמנת (id מ־scheduled_messages), גם הודעה שלא נשלחה בזמן. מי שתזמן, אדמין ומנהל. היא יוצאת בשם מי שתזמן. לא נשלח דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async input => {
      const it = (await item(input.id)).item;
      if (!it.canSendNow) throw new Error(`ההודעה ${it.statusLabel}, ואי אפשר לשלוח אותה עכשיו.`);
      return propose('scheduled_send_now', { route: 'POST /api/scheduled-sends/send-now', body: { id: it.id } },
        { title: 'שליחה עכשיו של הודעה מתוזמנת', icon: 'send', to: it.summary, fields: cardOf(it, [['מתי יישלח', 'עכשיו, במקום במועד שנקבע']]), ...(it.preview ? { text: it.preview } : {}), confirm: 'מאשר ושולח', doneText: 'ההודעה נשלחה' });
    },
  });
  tools.push({
    name: 'propose_scheduled_duplicate', label: () => 'מכין עותק של הודעה מתוזמנת לאישורך',
    description: `הצעה לשכפל הודעה מתוזמנת (id) כהודעה חדשה של המשתמש, למועד send_at (או לאותו מועד אם הוא עוד לפנינו). המקורית לא משתנה. ${SCHEDULE_RULES}`,
    input_schema: { type: 'object', properties: { id: { type: 'integer' }, send_at: { type: 'string' } }, required: ['id'] },
    run: async input => {
      const it = (await item(input.id)).item;
      const when = input.send_at ? await scheduleTime(db, input.send_at, now()) : null;
      if (!when && new Date(it.sendAt).getTime() <= now().getTime() + 60_000) throw new Error('המועד של ההודעה המקורית כבר עבר. לאיזה תאריך ושעה לתזמן את העותק?');
      return propose('message', { route: 'POST /api/scheduled-sends/duplicate', body: { id: it.id, ...(when ? { sendAt: input.send_at } : {}) } },
        { title: 'עותק של הודעה מתוזמנת', icon: 'copy', to: it.summary, fields: [['מתי', when ? when.label : it.when], ['ערוץ', it.channelLabel], ...((when ? when.shabbat : it.shabbat) ? [['שבת', SHABBAT_LINE]] : [])],
          ...(it.preview ? { text: it.preview } : {}), confirm: 'מאשר ומתזמן', doneText: 'העותק תוזמן' });
    },
  });
  if (can(me, 'settings.manage')) tools.push({
    name: 'propose_scheduled_settings', label: () => 'מכין שינוי בהגדרות התזמון לאישורך',
    description: 'הצעה לשנות את הגדרות התזמון: late_minutes (כמה דקות איחור מותר, 1 עד 1440; יותר מזה ההודעה לא נשלחת ומי שתזמן מקבל הודעה) ו־max_days (כמה ימים קדימה אפשר לתזמן, 1 עד 365).',
    input_schema: { type: 'object', properties: { late_minutes: { type: 'integer' }, max_days: { type: 'integer' } } },
    run: async input => {
      const body = { ...(input.late_minutes != null ? { lateMinutes: Number(input.late_minutes) } : {}), ...(input.max_days != null ? { maxDays: Number(input.max_days) } : {}) };
      if (!Object.keys(body).length) throw new Error('לא נבחר שינוי');
      return propose('settings', { route: 'POST /api/scheduled-sends/settings', body },
        { title: 'הגדרות התזמון', icon: 'settings', to: 'כל המערכת', fields: [...(body.lateMinutes ? [['איחור מותר', `${body.lateMinutes} דקות`]] : []), ...(body.maxDays ? [['תזמון קדימה', `עד ${body.maxDays} ימים`]] : [])], confirm: 'מאשר ושומר', alwaysConfirm: true });
    },
  });
  return tools;
}

