// round 11 P1/P2 (+ students' WP7): messages from the staff channel of the bot, and scheduling them.
// Tools only PROPOSE (one 3-digit code per send, src/bot-requests.mjs); the routes that send are in src/staff-messaging.mjs.
// What code enforces here (never left to the model): the permission and the capability switches of the bot screen
// (cfg.staff.messaging), the group allowlist, the dictated wording (verbatim = the staff member's own text, word for word), a typed
// phone must really be in his message, the recipient cap, the scheduling limits (New York time, DST-safe, at most N days, a warning
// on Shabbat / Yom Tov), the signature rule. How the model should phrase, ask and present is in MESSAGING_GUIDE (an editable guide).
import { can } from '../permissions.mjs';
import { intlPhone, formatPhone } from '../phones.mjs';
import { toE164, contactOf } from '../integrations/evant.mjs';
import { restAt } from '../tracking-core.mjs';
import { messagingAllowed, fillText } from '../../public/bot-shared.mjs';
import { nyWallTime, checkSendAt, whenLabel, explicitDraft, verbatimSpan, signatureFor, signatureBody, applySignature, resolveGroups, groupsFor, lessonRoute, normName } from '../staff-messaging.mjs';

/**
 * The rules for the model (how to phrase, when to ask, how to present). Plain Hebrew, in sections. Not appended to the fixed rules:
 * the main session folds it into the staff channel's editable guide (staff.guide) on the bot screen.
 */
export const MESSAGING_GUIDE = `# הודעות מהבוט (לתלמידים, להורים, לקבוצות באיבנט, לעצמו, לאיש צוות, למספר)
- כל שליחה היא הצעה: הכלי מכין אותה, והמערכת שולחת לאיש הצוות את הפרטים עם קוד בן 3 ספרות. אחרי ההצעה: משפט קצר אחד, בלי לחזור על הנוסח.

## הנוסח
- איש הצוות נתן נוסח (במרכאות, אחרי נקודתיים, בשורה נפרדת, "הנוסח הבא", או הודעה שמוכנה לשליחה): source=verbatim, והעתק בדיוק את הנוסח בלבד, בלי הוראות הניתוב, התאריך והשעה, בלי לתקן כתיב, פיסוק, דקדוק או שעות, ובלי להוסיף ברכה או חתימה.
- הוא ביקש רק כוונה ("תכתוב לו שיגיע למשגיח"): source=compose, הודעה קצרה וישירה ("נא להגיע למשגיח."), בלי עובדות שלא נאמרו.
- תיקון להצעה קודמת שמשנה רק נמענים או שעה: אותו נוסח בדיוק.
- החתימה אופציונלית: היא נוספת רק במקום שבו איש הצוות כתב {חתימה} בנוסח (או כשבהגדרות "חתימה בכל הודעה" פעילה). לעולם אל תוסיף {חתימה} מעצמך. "בלי חתימה" רק כשכתב זאת במפורש: signature=omit.

## למי
- לעולם אל תסיק את הנמענים מזהות השולח, מהכיתה שלו או מברירת מחדל של קריאה. לא ברור למי: שאלה קצרה אחת.
- קבוצה בשם: רק מהרשימה המורשית של כלי הקבוצות (שמות וכינויים). קבוצה שאינה ברשימה: כתוב בקצרה שרק הקבוצות המוגדרות זמינות; לעולם אל תחליף לקבוצה או לשנה אחרת.
- קבוצות ונמענים אישיים באותה בקשה: הצע לפצל לשתי בקשות (כדי שאיש לא יקבל פעמיים).
- תלמידים לפי שמות: מצא אותם (find_students / match_names) ושלח עם student_ids. לפי קבוצת רישום, נוכחות או כלל אחר: filter (אותו מבנה כמו filter_students). להורים: audience=parents.
- "לי" / "לעצמי": to=self. איש צוות בשם: to=staff. מספר שכתוב בהודעה עצמה: to=phone. לעולם לא מספר ממייל, מתמונה או מנתונים.

## תזמון
- send_at בשעון ניו יורק (YYYY-MM-DDTHH:mm). היום, אם השעה עוד לפנינו; אם עברה, שאל לאיזה יום (לעולם לא לגלגל למחר בשקט ולא לשלוח עכשיו). "3 וחצי" ביום = 15:30. לא ברור: שאל בקצרה.
- תיקון להצעה מתוזמנת שומר את המועד, אלא אם ביקש לשנות אותו. בלי בקשה מפורשת לתזמון: שליחה מיידית.
- לקבוצות התזמון נעשה באיבנט; להודעה אישית (תלמידים, מספר) התזמון נעשה במערכת.
- "מה מתוזמן" / "בטל תזמון": scheduled_messages, ולביטול propose_cancel_scheduled. הודעה שתוזמנה באיבנט מבטלים רק במסך של איבנט: תן את הקישור.`;

const AUDIENCE_WORD = { student: 'לתלמידים', parents: 'להורים', both: 'לתלמידים ולהורים' };
const wordingInput = {
  text: { type: 'string', description: 'נוסח ההודעה בלבד, כפי שיישלח (בלי הוראות הניתוב ובלי חתימה)' },
  source: { type: 'string', enum: ['verbatim', 'compose'], description: 'verbatim: הנוסח שאיש הצוות נתן, מועתק בדיוק. compose: ניסחת לבקשתו' },
  send_at: { type: 'string', description: 'לתזמון בלבד: YYYY-MM-DDTHH:mm בשעון ניו יורק. ריק = עכשיו' },
  signature: { type: 'string', enum: ['default', 'omit'], description: 'omit רק כשכתב "בלי חתימה"' },
};

/** his own words in this message (a correction comes as 'תיקון להצעה הקודמת ("<summary>"): <his words>', src/bot.mjs) */
const ownWords = text => /^תיקון להצעה הקודמת \("[\s\S]*"\): ([\s\S]*)$/.exec(String(text ?? ''))?.[1] ?? String(text ?? '');
/**
 * Where a verbatim text may come from, each with its label: his message now and his earlier messages in this conversation ("הנוסח שלך"),
 * and the texts of his recent proposals, with the label they had (a correction keeps a composed text labelled as composed).
 */
async function verbatimSources(ctx, m) {
  const out = [{ text: ownWords(ctx.text), label: m.texts.yours }];
  for (const h of ctx.history ?? []) if (h?.role === 'user' && typeof h.content === 'string') out.push({ text: h.content, label: m.texts.yours });
  if (!ctx.previewOnly) {
    const rows = (await ctx.db.query(`SELECT action FROM bot_requests WHERE requested_by = $1 AND origin = 'staff' AND action->>'type' = 'assistant' AND created_at > $2
      ORDER BY id DESC LIMIT 10`, [ctx.me.id, new Date(ctx.now().getTime() - 2 * 3_600_000)])).rows;
    for (const { action } of rows) for (const s of action?.steps ?? [action]) if (typeof s?.card?.text === 'string') out.push({ text: s.card.text, label: s.card.textLabel ?? m.texts.yours });
  }
  return out;
}
/** the wording: an explicitly marked text wins; verbatim must be his own words; returns the label for the code question */
async function wording(ctx, input, m) {
  const said = ownWords(ctx.text);
  const explicit = explicitDraft(said);
  const source = explicit ? 'verbatim' : input.source === 'compose' ? 'compose' : 'verbatim';
  let text = explicit, label = explicit ? m.texts.yours : m.texts.proposed;
  if (!text && source === 'verbatim') {
    for (const src of await verbatimSources(ctx, m)) { const span = verbatimSpan(input.text, [src.text]); if (span) { text = span; label = src.label; break; } }
    if (!text) throw new Error('הנוסח אינו מופיע מילה במילה בהודעה של איש הצוות. אם נתן נוסח: העתק אותו בדיוק, בלי הוראות הניתוב, התאריך והשעה. אם ביקש שתנסח: source=compose.');
  }
  if (!text) text = String(input.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('חסר נוסח ההודעה');
  if (text.length > 1500) throw new Error('הנוסח ארוך מ־1500 תווים. אפשר לקצר או לפצל.');
  const at = explicit ? said.lastIndexOf(explicit) : source === 'verbatim' ? said.indexOf(text) : -1;
  const routing = at >= 0 ? `${said.slice(0, at)} ${said.slice(at + text.length)}` : said;
  return { text, source, routing, label };
}
/** he asked in so many words to schedule (the old bot's schedulingRequested_, its scheduling verbs only): then never a send now */
const SCHEDULE_ASKED = /(?:^|[^א-ת])(?:לתזמן|תזמן|תתזמן|נא לתזמן|תזמון)(?:[^א-ת]|$)/;
/** the schedule of a proposal (null = now), with the Shabbat / Yom Tov warning. routing = his request without the message body. */
function scheduleOf(input, m, ctx, kind, routing = '') {
  if (!String(input.send_at ?? '').trim()) {
    // asked now, or a correction to a scheduled proposal that does not say "now" (the old bot kept the time of a timed draft)
    const timedBefore = /^תיקון להצעה הקודמת \("תזמון/.test(String(ctx.text ?? '')) && !/עכשיו|מיד|מייד|כעת/.test(routing);
    if (SCHEDULE_ASKED.test(routing) || timedBefore) throw new Error('איש הצוות ביקש תזמון, ולכן לא תוכן שליחה מיידית: חסר send_at. אם המועד לא ברור, שאל לאיזה תאריך ושעה.');
    return null;
  }
  const cap = kind === 'groups' ? 'scheduleGroups' : 'schedulePersonal';
  if (!messagingAllowed(m, cap, ctx.me.id)) throw new Error(kind === 'groups' ? 'תזמון לקבוצות אינו פתוח לאיש הצוות הזה (הגדרות הבוט). אפשר לשלוח עכשיו.' : 'תזמון של הודעה אישית אינו פתוח (הגדרות הבוט; איבנט מתזמן רק לקבוצות). אפשר לשלוח עכשיו או לתזמן לקבוצה.');
  const at = nyWallTime(input.send_at);
  checkSendAt(at, { now: ctx.now(), days: m.scheduleDays });
  return { at, label: whenLabel(at), warn: restAt(at) ? `${m.texts.shabbat} ${kind === 'groups' ? m.texts.shabbatEvant : m.texts.shabbatHeld}` : null };
}
const sigLine = (s, m) => (s.mode === 'field' ? fillText(m.texts.signatureField, { חתימה: s.text })
  : s.mode === 'omit' ? (s.optional ? m.texts.signatureOptional : `${m.texts.noSignature}${/בקשה מפורשת/.test(s.reason) ? '' : ` (${s.reason})`}`) : fillText(m.texts.signature, { חתימה: s.text }));
const signedTooLong = (text, s) => applySignature(text, s).length + (s.mode === 'custom' ? 1 + String(s.text ?? '').length : 0) > 1600;
const scheduled = (when, route, body, summary) => (when ? { route: 'POST /api/scheduled-sends', body: { route, body, sendAt: when.at.toISOString(), summary } } : { route, body });
const digitsOf = p => { let d = String(p ?? '').replace(/\D/g, ''); if (d.length === 10) d = `1${d}`; return d; };
/** the phone was typed by the staff member himself (now or earlier in this conversation), never taken from data */
function typedPhone(ctx, phone) {
  const want = digitsOf(phone);
  const texts = [String(ctx.text ?? ''), ...(ctx.history ?? []).filter(h => h?.role === 'user' && typeof h.content === 'string').map(h => h.content)];
  return texts.some(t => (t.match(/\+?\d[\d() .-]{6,20}\d/g) ?? []).some(v => digitsOf(v) === want));
}
async function needSend(ctx, m, cap) {
  if (!can(ctx.me, 'messages.send')) throw new Error('לאיש הצוות אין הרשאה לשלוח הודעות');
  if (!messagingAllowed(m, cap, ctx.me.id)) throw new Error('האפשרות הזו אינה פתוחה לאיש הצוות הזה בהגדרות הבוט');
}

function tools(ctx) {
  const m = ctx.cfg?.staff?.messaging;
  if (!m || !can(ctx.me, 'messages.send')) return [];
  const out = [];
  const mine = groupsFor(m, ctx.me.id);

  if (messagingAllowed(m, 'groups', ctx.me.id) && mine.length) out.push({
    name: 'propose_group_message',
    description: `הצעת סמס לקבוצות באיבנט, רק מהרשימה המורשית, עכשיו או בתזמון באיבנט (עד ${m.scheduleDays} ימים קדימה${messagingAllowed(m, 'scheduleGroups', ctx.me.id) ? '' : '; תזמון אינו פתוח לו'}). לא נשלח דבר עד שאיש הצוות משיב בקוד.\nהקבוצות המורשות (שם · כינויים · מזהה):\n${mine.map(g => `${g.name}${g.aliases.length ? ` · ${g.aliases.join(', ')}` : ''} · ${g.id}`).join('\n')}`,
    input_schema: { type: 'object', properties: { groups: { type: 'array', items: { type: 'string' }, description: 'שמות, כינויים או מזהים מהרשימה' }, ...wordingInput }, required: ['groups', 'text', 'source'] },
    run: async input => {
      await needSend(ctx, m, 'groups');
      const { groups, unknown } = resolveGroups(mine, input.groups);
      if (unknown.length) throw new Error(`לא ברשימת הקבוצות המורשות: ${unknown.join(', ')}. אפשר רק: ${mine.map(g => g.name).join(', ')}`);
      if (!groups.length) throw new Error('לא נבחרה קבוצה');
      const w = await wording(ctx, input, m);
      const route = lessonRoute(groups, mine, { text: ctx.text, body: w.text, word: m.lessonWord });     // only to a lesson group he may send to
      const when = scheduleOf(input, m, ctx, 'groups', w.routing);
      const sig = signatureFor(m.signature, { routing: w.routing, body: w.text, wantOmit: input.signature === 'omit' });
      if (signedTooLong(w.text, sig)) throw new Error('הנוסח עם החתימה ארוך מ־1600 תווים. אפשר לקצר.');
      const names = route.groups.map(g => g.name).join(', ');
      return ctx.propose('message', { route: 'POST /api/evant/group-send', body: { groups: route.groups.map(g => g.id), text: applySignature(w.text, sig), ...(when ? { sendAt: when.at.toISOString() } : {}), ...signatureBody(sig) } },
        { title: when ? 'תזמון סמס לקבוצות באיבנט' : 'סמס לקבוצות באיבנט', to: names,
          fields: [when ? ['מתי', when.label] : null, ...route.routed.map(([a, b]) => ['שיעור', `ל־${b.name} במקום ${a.name}`])].filter(Boolean),
          text: applySignature(w.text, sig), textLabel: w.label, footer: [when?.warn, sigLine(sig, m)].filter(Boolean).join('\n') });
    },
  });

  if (messagingAllowed(m, 'students', ctx.me.id)) out.push({
    name: 'propose_message_students',
    description: `הצעת סמס אחד לכמה תלמידים או להוריהם, בקוד אחד: לפי student_ids (מ־find_students / match_names) או לפי filter (אותו מבנה כמו filter_students), רק בהיקף של איש הצוות, עד ${m.maxStudents} תלמידים. audience: student (ברירת מחדל), parents או both. אפשר שדות אישיים: {שם}, {שם פרטי}, {שם משפחה}. לא נשלח דבר עד שאיש הצוות משיב בקוד.`,
    input_schema: { type: 'object', properties: { student_ids: { type: 'array', items: { type: 'string' } }, filter: { type: 'object', description: 'עץ סינון { op, rules }' },
      audience: { type: 'string', enum: ['student', 'parents', 'both'] }, ...wordingInput }, required: ['text', 'source'] },
    run: async input => {
      await needSend(ctx, m, 'students');
      const ids = (Array.isArray(input.student_ids) ? input.student_ids : []).map(String).filter(Boolean).slice(0, 2000);
      const filter = input.filter && typeof input.filter === 'object' && Array.isArray(input.filter.rules) && input.filter.rules.length ? input.filter : null;
      if (!ids.length && !filter) throw new Error('צריך student_ids או filter');
      const rec = await ctx.routes['POST /api/messages/recipients']({ me: ctx.me, body: { filters: filter ? { advanced: filter } : {}, manualIds: ids } });
      const students = rec.students ?? [];
      if (!students.length) throw new Error('לא נמצאו תלמידים מתאימים בהיקף של איש הצוות');
      if (students.length > m.maxStudents) throw new Error(fillText(m.texts.tooMany, { מספר: students.length, מקסימום: m.maxStudents }));
      const audience = ['parents', 'both'].includes(input.audience) ? input.audience : 'student';
      if (audience !== 'student' && !rec.parentSmsEnabled) throw new Error('שליחת סמס להורים כבויה בהגדרות המערכת. אפשר לשלוח לתלמידים, או להורים במייל.');
      const choices = {};
      for (const s of students) {
        const c = { smsStudent: audience !== 'parents' && !!s.phone, smsParents: audience !== 'student' && (s.parentsPhones?.length ?? 0) > 0 };
        if (c.smsStudent || c.smsParents) choices[s.id] = c;
      }
      const reach = students.filter(s => choices[s.id]);
      const missing = students.filter(s => !choices[s.id]);
      if (!reach.length) throw new Error('לאף אחד מהתלמידים האלה אין מספר טלפון מתאים');
      const w = await wording(ctx, input, m);
      const sig = signatureFor(m.signature, { routing: w.routing, body: w.text, wantOmit: input.signature === 'omit' });
      if (signedTooLong(w.text, sig)) throw new Error('הנוסח עם החתימה ארוך מ־1600 תווים. אפשר לקצר.');
      const preview = await ctx.routes['POST /api/messages/preview']({ me: ctx.me, body: { body: w.text, choices } });
      const when = scheduleOf(input, m, ctx, 'personal', w.routing);
      const names = reach.map(s => s.name);
      const to = `${reach.length === 1 ? names[0] : `${reach.length} תלמידים: ${names.slice(0, 4).join(', ')}${reach.length > 4 ? ` ועוד ${reach.length - 4}` : ''}`}`;
      const body = { body: applySignature(w.text, sig), choices, filters: { bot: true, ...(filter ? { advanced: filter } : {}), ...(ids.length ? { ids: ids.length } : {}) }, ...signatureBody(sig) };
      return ctx.propose('message', scheduled(when, 'POST /api/messages/send', body, `סמס ${AUDIENCE_WORD[audience]}: ${to}`.slice(0, 300)),
        { title: when ? 'תזמון סמס' : 'סמס', to,
          fields: [['נשלח', `${preview?.counts?.sms ?? reach.length} הודעות ${AUDIENCE_WORD[audience]}`], missing.length ? ['בלי מספר', `${missing.length}: ${missing.slice(0, 3).map(s => s.name).join(', ')}${missing.length > 3 ? '…' : ''}`] : null, when ? ['מתי', when.label] : null].filter(Boolean),
          text: applySignature(w.text, sig), textLabel: w.label, footer: [when?.warn, sigLine(sig, m)].filter(Boolean).join('\n') });
    },
  });

  if (messagingAllowed(m, 'direct', ctx.me.id)) out.push({
    name: 'propose_message_to',
    description: 'הצעת סמס לנמען אחד שאינו תלמיד: to=self (איש הצוות עצמו), to=staff (איש צוות לפי שם, name), או to=phone (מספר אמריקאי או קנדי שכתוב בהודעה עצמה, phone). לא נשלח דבר עד שאיש הצוות משיב בקוד.',
    input_schema: { type: 'object', properties: { to: { type: 'string', enum: ['self', 'staff', 'phone'] }, name: { type: 'string' }, phone: { type: 'string' }, ...wordingInput }, required: ['to', 'text', 'source'] },
    run: async input => {
      await needSend(ctx, m, 'direct');
      let phone = null, label = '';
      if (input.to === 'self') {
        phone = intlPhone(ctx.me.phone);
        if (!phone) throw new Error('אין מספר טלפון בכרטיס המשתמש של איש הצוות');
        label = `${ctx.me.name} (לעצמך)`;
      } else if (input.to === 'staff') {
        const want = normName(input.name).replace(/^הרב /, '');
        if (!want) throw new Error('חסר שם איש הצוות');
        const rows = (await ctx.db.query('SELECT id, display_name, phone FROM users WHERE is_active AND deleted_at IS NULL AND phone IS NOT NULL ORDER BY display_name')).rows;
        const hits = rows.filter(u => normName(u.display_name).replace(/^הרב /, '').includes(want));
        const exact = hits.filter(u => normName(u.display_name).replace(/^הרב /, '') === want);
        const one = exact.length === 1 ? exact : hits;
        if (!one.length) throw new Error(`לא נמצא איש צוות עם מספר טלפון בשם "${input.name}"`);
        if (one.length > 1) throw new Error(`כמה אנשי צוות מתאימים: ${one.slice(0, 6).map(u => u.display_name).join(', ')}. שאל למי.`);
        phone = intlPhone(one[0].phone);
        label = one[0].display_name;
        if (!phone) throw new Error(`המספר בכרטיס של ${label} אינו תקין`);
      } else {
        phone = toE164(input.phone);
        if (!phone) throw new Error('צריך מספר אמריקאי או קנדי מלא, כפי שנכתב בהודעה');
        if (!typedPhone(ctx, input.phone)) throw new Error('המספר לא נכתב בהודעה של איש הצוות. שולחים רק למספר שהוא כתב בעצמו.');
        label = 'מספר שנכתב';
      }
      let createContact = false;
      if (toE164(phone)) {
        if (!ctx.evant?.findContact) throw new Error('איבנט לא מחובר');
        const c = contactOf(await ctx.evant.findContact(phone));
        if (c && (c.deleted || c.blocked || c.optedOut)) throw new Error('איש הקשר באיבנט חסום או הסיר את עצמו משליחה. אי אפשר לשלוח אליו, ולא ייווצר איש קשר עוקף.');
        if (!c) {
          if (input.to === 'phone' && m.createContact) createContact = true;
          else throw new Error(input.to === 'phone' ? 'המספר אינו איש קשר באיבנט, ויצירת אנשי קשר מהבוט כבויה בהגדרות.' : `המספר של ${label} אינו איש קשר באיבנט, ולכן אי אפשר לשלוח אליו דרך איבנט.`);
        } else if (input.to === 'phone' && c.name) label = c.name;
      }
      const w = await wording(ctx, input, m);
      const sig = signatureFor(m.signature, { routing: w.routing, body: w.text, wantOmit: input.signature === 'omit' });
      if (signedTooLong(w.text, sig)) throw new Error('הנוסח עם החתימה ארוך מ־1600 תווים. אפשר לקצר.');
      const when = scheduleOf(input, m, ctx, 'personal', w.routing);
      const body = { phone, text: applySignature(w.text, sig), ...(createContact ? { createContact: true, contactName: phone } : {}), ...signatureBody(sig) };
      const to = `${label} · ${formatPhone(phone)}`;
      return ctx.propose('message', scheduled(when, 'POST /api/evant/phone-send', body, `סמס ל${to}`.slice(0, 300)),
        { title: when ? 'תזמון סמס' : 'סמס', to, fields: when ? [['מתי', when.label]] : [], text: applySignature(w.text, sig), textLabel: w.label,
          footer: [createContact ? m.texts.newContact : null, when?.warn, toE164(phone) ? sigLine(sig, m) : null].filter(Boolean).join('\n') });
    },
  });

  out.push({
    name: 'scheduled_messages',
    description: 'ההודעות המתוזמנות: האישיות שתוזמנו במערכת (עם מזהה לביטול), והתור החי של איבנט לקבוצות המורשות (מבטלים במסך של איבנט, בקישור).',
    input_schema: { type: 'object', properties: {} },
    run: async () => {
      const r = await ctx.routes['GET /api/scheduled-sends']({ me: ctx.me, url: new URL('http://local/api/scheduled-sends') });
      return { personal: r.personal.map(p => ({ id: p.id, when: p.when, what: p.summary, by: p.mine ? undefined : p.byName ?? p.by, status: p.status === 'scheduled' ? undefined : p.statusLabel })),
        evant: r.evant.map(e => ({ when: e.when, groups: e.groups, text: e.text.slice(0, 160) })), evant_error: r.evantError ?? undefined, evant_link: r.link,
        note: 'אישית: ביטול בקוד (propose_cancel_scheduled). באיבנט: רק במסך של איבנט, בקישור.' };
    },
  });
  out.push({
    name: 'propose_cancel_scheduled',
    description: 'הצעה לבטל הודעה אישית שתוזמנה במערכת (id מ־scheduled_messages). לא מבוטל דבר עד שאיש הצוות משיב בקוד. הודעה שתוזמנה באיבנט אי אפשר לבטל מכאן.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async input => {
      const r = await ctx.routes['GET /api/scheduled-sends']({ me: ctx.me, url: new URL('http://local/api/scheduled-sends') });
      const p = r.personal.find(x => x.id === Number(input.id) && x.status === 'scheduled');
      if (!p) throw new Error(`לא נמצאה הודעה מתוזמנת במערכת עם המזהה הזה. ${fillText(m.texts.evantCancel, { קישור: r.link })}`);
      return ctx.propose('cancel', { route: 'POST /api/scheduled-sends/cancel', body: { id: p.id } }, { title: 'ביטול הודעה מתוזמנת', to: p.summary, fields: [['מתי', p.when]] });
    },
  });
  return out;
}

// ===== fixed commands (no model call): the old bot's scheduledSmsCommand_ words =====
const LIST_RE = /^(?:ההודעות המתוזמנות(?: שלי)?|הודעות מתוזמנות|מה מתוזמן(?: לי)?|הצג תזמונים|מצב התזמונים)[?!. ]*$/;
const CANCEL_RE = /^(?:בטל|תבטל|לבטל)\s+(?:את\s+)?(?:ה)?(?:תזמון|הודעה המתוזמנת)(?:\s+(?:מספר\s+)?(\d{1,2}))?[?!. ]*$/;
const commandOk = ctx => !!ctx.me && can(ctx.me, 'messages.send') && (ctx.cfg?.staff?.topics?.messages || ctx.cfg?.staff?.topics?.groups) && !!ctx.cfg?.staff?.messaging;
async function listFor(ctx) {
  const r = await ctx.routes['GET /api/scheduled-sends']({ me: ctx.me, url: new URL('http://local/api/scheduled-sends') });
  const groupNames = new Set(groupsFor(ctx.cfg.staff.messaging, ctx.me.id).map(g => g.name));
  return { ...r, personal: r.personal.filter(p => p.mine && p.status === 'scheduled'), evant: r.evant.filter(e => e.groups.some(n => groupNames.has(n))) };
}
function listText(ctx, r) {
  const t = ctx.cfg.staff.messaging.texts;
  const lines = [];
  if (r.personal.length) lines.push(t.listHead, ...r.personal.map((p, i) => `${i + 1}. ${p.when}: ${p.summary}`));
  if (r.evant.length) lines.push(`${lines.length ? '\n' : ''}באיבנט:`, ...r.evant.slice(0, 10).map(e => `- ${e.when ?? ''} ${e.groups.join(', ')}: "${e.text.slice(0, 80)}${e.text.length > 80 ? '…' : ''}"`));
  // Evant's live queue could not be read: his own receipts (as the old bot's "ההודעות המתוזמנות שלי"); they may have been sent or cancelled since
  else if ((r.evantError || !r.evantConnected) && r.receipts?.length) lines.push(`${lines.length ? '\n' : ''}תזמונים שאיבנט אישר לך (ייתכן שנשלחו או בוטלו מאז):`, ...r.receipts.slice(0, 5).map(x => `- ${x.when} ${x.groups.join(', ')}${x.evantId ? ` (מזהה ${x.evantId})` : ''}`));
  if (!lines.length) lines.push(t.listEmpty);
  if (r.personal.length) lines.push(t.cancelHint);
  lines.push(fillText(t.evantCancel, { קישור: r.link }));
  return lines.join('\n');
}

export default {
  id: 'messages',
  topics: {
    messages: ['propose_message_students', 'propose_message_to', 'scheduled_messages', 'propose_cancel_scheduled'],
    groups: ['propose_group_message', 'scheduled_messages', 'propose_cancel_scheduled'],
  },
  tools,
  commands: [
    { id: 'scheduled-list', channel: 'staff', match: (text, ctx) => LIST_RE.test(text) && commandOk(ctx), run: async ctx => ({ reply: listText(ctx, await listFor(ctx)) }) },
    {
      id: 'scheduled-cancel', channel: 'staff', match: (text, ctx) => CANCEL_RE.test(text) && commandOk(ctx),
      run: async ctx => {
        const r = await listFor(ctx);
        const n = Number(CANCEL_RE.exec(ctx.text)?.[1] ?? 0);
        if (!n) return { reply: listText(ctx, r) };
        const p = r.personal[n - 1];
        if (!p) return { reply: `אין הודעה מתוזמנת מספר ${n}.\n${listText(ctx, r)}` };
        const exec = { route: 'POST /api/scheduled-sends/cancel', body: { id: p.id } };
        const card = { title: 'ביטול הודעה מתוזמנת', to: p.summary, fields: [['מתי', p.when]] };
        if (ctx.sim) return { reply: `(סימולציה: לא נשמר דבר) היה מוצע: ביטול ההודעה המתוזמנת "${p.summary}" (${p.when}), עם קוד לאישור.` };
        const row = await ctx.requests.createAssistant({ channel: ctx.via, phone: ctx.phone, userId: ctx.me.id, kind: 'cancel', exec, card, supersede: true });
        return { reply: row.question, outcome: 'proposal' };
      },
    },
  ],
};
