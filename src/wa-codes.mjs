// Round 22 (the user, 24.11): one switch, "קודי אימות גם בוואטסאפ", for every place a code goes to a phone: the sign-in here,
// the parents' portal (it asks through POST /api/v1/portal/code: WhatsApp, and SMS to an Israeli number) and the admission form
// (talmidim). Saved in the settings
// table under whatsapp_codes (true / false; nothing saved = off, until Meta approves the template).
// - On: a mobile number gets the code by SMS and by WhatsApp together, with no choice. A number that SMS does not reach (not
//   Israeli, not American) gets it by WhatsApp only, with no error. Each channel is sent on its own: one that fails does not stop
//   the other, and a failure is a fault for the staff only.
// - Off: no WhatsApp anywhere (no choice, no button, no text), as before. E-mail is the same in both.
// The switch counts only when the server can send the code by WhatsApp (an approved authentication template,
// WHATSAPP_LOGIN_TEMPLATE); the demo always can (nothing really goes out). Seen and changed with settings.manage, as on the screen
// (ניהול ← טאבלטים ← "כניסה בטאבלטים ובאתר"), and by the assistant and MCP through the same routes.
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { smsReach } from './phones.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const WA_CODES_KEY = 'whatsapp_codes';

/** what is saved (true only when someone switched it on) */
export const waCodesSaved = async db => (await getSetting(db, WA_CODES_KEY, false)) === true;

/**
 * The channels of one code to this number (E.164) while the switch is on: SMS and WhatsApp where SMS reaches (Israel, the US)
 * and may go (sms: false, e.g. no Israeli SMS provider, or the public site's daily SMS cap), otherwise WhatsApp only.
 */
export const codeChannels = (phone, { sms = true } = {}) => (sms && smsReach(phone) ? ['sms', 'whatsapp'] : ['whatsapp']);

/**
 * One code by every channel, each on its own: a channel that fails (or throws at once) does not stop the others.
 * fault(channel, error) for each failure. Resolves to the channels that went.
 */
export async function sendEach(channels, send, fault) {
  const results = await Promise.allSettled(channels.map(ch => Promise.resolve().then(() => send(ch))));
  results.forEach((r, i) => { if (r.status === 'rejected') { try { fault(channels[i], r.reason); } catch { /* a fault that cannot be written does not matter here */ } } });
  return channels.filter((_, i) => results[i].status === 'fulfilled');
}

/**
 * GET / POST /api/settings/whatsapp-codes (settings.manage). ready(): whether WhatsApp can send the code at all (the template).
 * { on: saved, ready, active: on && ready } — active is what the three places follow.
 */
export function waCodesRoutes({ db, ready }) {
  const state = async () => { const on = await waCodesSaved(db); const r = !!(await ready()); return { on, ready: r, active: on && r }; };
  const need = me => {
    if (!me) throw fail(401, 'לא מחובר');
    if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
  };
  return {
    'GET /api/settings/whatsapp-codes': async ({ me }) => { need(me); return state(); },
    'POST /api/settings/whatsapp-codes': async ({ me, body }) => {
      need(me);
      if (typeof body?.on !== 'boolean') throw fail(400, 'צריך לשלוח on: true (דלוק) או false (כבוי)');
      await db.tx(async q => {
        await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [WA_CODES_KEY, JSON.stringify(body.on)]);
        await audit(q, { userId: me.id, action: 'settings.whatsapp_codes', entity: 'settings', entityId: WA_CODES_KEY, after: { on: body.on } });
      });
      return { ok: true, ...(await state()) };
    },
  };
}

const DESCRIBE = 'המתג "קודי אימות גם בוואטסאפ" (ניהול ← טאבלטים ← "כניסה בטאבלטים ובאתר"), אחד לשלושה מקומות: הכניסה למערכת הרישום, האזור האישי וטופס ההרשמה של קבלת התלמידים. דלוק: מי שמקליד מספר נייד מקבל את הקוד גם ב־SMS וגם בוואטסאפ, בלי בחירה; מספר שאינו ישראלי או אמריקאי מקבל אותו רק בוואטסאפ. כבוי: אין וואטסאפ בכלל. מייל לא משתנה. ready: האם תבנית האימות של וואטסאפ מוגדרת בשרת (בלעדיה גם מתג דלוק פועל כמו כבוי); active: מה שבאמת חל עכשיו.';

/** MCP (src/mcp.mjs): read and set the switch, with the screen's permission */
export function waCodesMcpTools() {
  return [
    { name: 'whatsapp_codes', title: 'קודי אימות בוואטסאפ: המצב', description: `${DESCRIBE} מחזיר { on, ready, active }.`, perm: 'settings.manage',
      input: { type: 'object', properties: {}, additionalProperties: false }, run: (_a, api) => api.call('GET /api/settings/whatsapp-codes') },
    { name: 'whatsapp_codes_set', title: 'קודי אימות בוואטסאפ: הדלקה או כיבוי', description: `${DESCRIBE} on: true מדליק, false מכבה. חל מיד בשלושת המקומות.`, perm: 'settings.manage', write: true, idempotent: true,
      input: { type: 'object', properties: { on: { type: 'boolean', description: 'true = דלוק, false = כבוי' } }, required: ['on'], additionalProperties: false },
      run: (a, api) => api.call('POST /api/settings/whatsapp-codes', { body: { on: a.on } }) },
  ];
}

/**
 * The internal assistant (src/ai.mjs): the state, and a card to switch it (a settings change: always a card, ALWAYS_CONFIRM).
 * Through the same route as the screen, with the asker's own permission.
 */
export function waCodesAiTools({ me, propose, routes }) {
  const get = routes?.['GET /api/settings/whatsapp-codes'];
  if (!get || !can(me, 'settings.manage')) return [];
  const state = () => get({ me, url: new URL('http://local/api/settings/whatsapp-codes'), body: {}, req: { headers: {} }, res: null, ip: 'ai' });
  const tools = [{
    name: 'whatsapp_codes_status', label: () => 'בודק את קודי האימות בוואטסאפ',
    description: DESCRIBE,
    input_schema: { type: 'object', properties: {} },
    run: state,
  }];
  if (propose) tools.push({
    name: 'propose_whatsapp_codes', label: input => (input.on ? 'מכין הדלקה של קודי האימות בוואטסאפ לאישורך' : 'מכין כיבוי של קודי האימות בוואטסאפ לאישורך'),
    description: `הצעה להדליק (on: true) או לכבות (on: false) את ${DESCRIBE} לא קורה דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] },
    run: async input => {
      if (typeof input.on !== 'boolean') throw new Error('צריך לבחור: on: true (דלוק) או false (כבוי)');
      const r = (await state()).ready;
      const fields = [['מה', input.on ? 'דלוק: הקוד נשלח גם ב־SMS וגם בוואטסאפ (מספר מחו״ל: רק בוואטסאפ)' : 'כבוי: בלי וואטסאפ, הקוד נשלח ב־SMS או במייל כמו קודם'],
        ['איפה', 'הכניסה למערכת הרישום, האזור האישי וטופס ההרשמה של קבלת התלמידים'],
        ...(input.on && !r ? [['שים לב', 'התבנית של קוד האימות בוואטסאפ עוד לא הוגדרה בשרת, ולכן בינתיים הכל ימשיך כמו כשהמתג כבוי']] : [])];
      return propose('whatsapp_codes', { route: 'POST /api/settings/whatsapp-codes', body: { on: input.on } }, { title: 'קודי אימות בוואטסאפ', icon: 'shield', to: 'כל המערכת', fields, confirm: 'מאשר' });
    },
  });
  return tools;
}
