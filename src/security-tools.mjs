// אבטחת חשבונות: כלים לחיבור MCP (src/mcp.mjs) ולעוזר הפנימי (src/ai.mjs).
// הכל עובר דרך הנתיבים של src/account-security.mjs, עם אותן בדיקות הרשאה כמו המסכים (ניהול משתמשים לכלים של המנהל).
import { hebrewDateTime } from '../public/hebrew.mjs';
import { revokeManyText } from '../public/revoke-text.mjs';

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const sessionBrief = x => ({ id: x.id, device: x.tablet ? `${x.tablet} (${x.browser})` : x.browser, signedInWith: x.methodLabel ?? undefined, lastSeen: x.lastSeenAt, since: x.createdAt,
  current: x.current || undefined, waitingToSignOut: x.pendingSignout || undefined });
const passkeyBrief = p => ({ id: p.id, name: p.name, created: p.createdAt, lastUsed: p.lastUsedAt ?? undefined, synced: p.synced });
const when = d => { try { return d ? hebrewDateTime(d) : '—'; } catch { return String(d ?? '—'); } };
/** APK 1.6.2: the tablets "revoke the tablets too" revokes (as public/security.mjs revokedTablets), with their app's version */
const revokedTablets = r => [...new Map((r?.sessions ?? []).filter(x => x.tablet && !x.tabletRevoked && !x.pendingSignout)
  .map(x => [x.tabletId ?? x.tablet, { label: x.tablet, info: x.tabletApp }])).values()];

/** כלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs (perm, write, destructive, idempotent) */
export function securityMcpTools() {
  return [
    { name: 'my_sessions', title: 'החיבורים שלי', description: 'המכשירים והדפדפנים שמחוברים עכשיו לחשבון שלי: איזה מכשיר, איך נכנסו ומתי נראו לאחרונה.', perm: null, input: obj({}),
      run: async (_a, api) => ({ sessions: (await api.call('GET /api/sessions')).sessions.map(sessionBrief) }) },
    { name: 'my_signout_others', title: 'יציאה מכל המכשירים האחרים', description: 'ניתוק כל החיבורים לחשבון שלי, חוץ מהחיבור הזה. טאבלט בלי אינטרנט יוצא כשהוא מתחבר, והרישומים שנעשו בו עד אז נשארים תקפים.', perm: null, write: true, destructive: true, idempotent: true, input: obj({}),
      run: (_a, api) => api.call('POST /api/sessions/end-others') },
    { name: 'user_sessions_list', title: 'חיבורים ומפתחות של משתמש', description: 'למנהל: איפה משתמש מחובר עכשיו (מכשיר, דרך הכניסה, נראה לאחרונה), אילו מפתחות גישה (טביעת אצבע / Face ID / מפתח במחשב) יש לו, ואילו חיבורי Claude / ChatGPT. id מ־users_list.', perm: 'users.manage',
      input: obj({ id: s('מזהה המשתמש') }, ['id']),
      run: async (a, api) => { const r = await api.call('GET /api/users/security', { query: { id: a.id } }); return { user: r.user, sessions: r.sessions.map(sessionBrief), passkeys: r.passkeys.map(passkeyBrief), connectors: r.connectors }; } },
    { name: 'user_signout_all', title: 'ניתוק משתמש מכל המכשירים', description: 'למנהל: ניתוק כל החיבורים של משתמש (או חיבור אחד עם sessionId). מכשיר בלי אינטרנט יוצא ברגע שהוא מתחבר. הרישומים שנעשו עד הניתוק נשארים תקפים, אלא אם revokeDevices: true (גם ביטול הטאבלטים שהוא מחובר בהם; רישומים שנחתמו בהם מעכשיו יידחו. האפליקציה בטאבלט שבוטל, מגרסה 1.6.2, מנסה קודם לשלוח את הרישומים שממתינים, עד דקה כשיש רשת, ואחר כך מוחקת את הנתונים המקומיים, כולל הרישומים של כל הרושמים בטאבלט; מה שלא נשלח נמחק, והמספר נרשם ביומן הפעולות כשהמכשיר מדווח. אפליקציה בגרסה ישנה יותר לא מוחקת כלום. revokeDevices דורש גם הרשאת ניהול טאבלטים). includeConnectors: true מנתק גם חיבורי Claude / ChatGPT.',
      perm: 'users.manage', write: true, destructive: true, idempotent: true,
      input: obj({ id: s('מזהה המשתמש'), sessionId: s('חיבור אחד בלבד (מ־user_sessions_list)'), revokeDevices: { type: 'boolean' }, includeConnectors: { type: 'boolean' } }, ['id']),
      run: (a, api) => api.call('POST /api/users/signout', { body: a }) },
    { name: 'user_passkeys_list', title: 'מפתחות הגישה של משתמש', description: 'למנהל: מפתחות הגישה (טביעת אצבע, זיהוי פנים, מפתח במחשב) שמשתמש הוסיף, מתי נוצרו ומתי שימשו לאחרונה.', perm: 'users.manage',
      input: obj({ id: s('מזהה המשתמש') }, ['id']),
      run: async (a, api) => ({ passkeys: (await api.call('GET /api/users/security', { query: { id: a.id } })).passkeys.map(passkeyBrief) }) },
    { name: 'user_passkey_remove', title: 'הסרת מפתח גישה', description: 'הסרת מפתח גישה (של המשתמש עצמו, או למנהל: של כל משתמש). אחרי ההסרה אי אפשר להיכנס איתו; הכניסה בקוד חד־פעמי ממשיכה לעבוד.', perm: null, write: true, destructive: true, idempotent: true,
      input: obj({ passkeyId: s('מזהה המפתח (מ־user_passkeys_list)') }, ['passkeyId']),
      run: (a, api) => api.call('POST /api/passkeys/remove', { body: { id: a.passkeyId } }) },
    { name: 'user_rename', title: 'שינוי שם של משתמש', description: 'למנהל: שינוי השם לתצוגה ו/או שם המשתמש לכניסה. נרשם ביומן עם השם הקודם, והשם החדש מופיע בכל המערכת מיד.', perm: 'users.manage', write: true, idempotent: true,
      input: obj({ id: s('מזהה המשתמש'), displayName: s('השם החדש לתצוגה'), username: s('שם משתמש חדש לכניסה (ריק = בלי שם משתמש)') }, ['id']),
      run: (a, api) => api.call('POST /api/users/rename', { body: a }) },
  ];
}

/** כלים לעוזר הפנימי: קריאה מיידית, ושינויים כהצעה שהמשתמש מאשר בכרטיס */
export function securityAiTools({ db, me, propose, can, routes }) {
  const tools = [];
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL(`http://local${key.split(' ')[1]}`);
    for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body, req: { headers: {} }, res: null, ip: 'ai' });
  };
  tools.push({
    name: 'my_sessions', label: () => 'בודק את החיבורים שלך',
    description: 'המכשירים שמחוברים עכשיו לחשבון של המשתמש (מכשיר, דרך הכניסה, נראה לאחרונה). ליציאה מהם: "החשבון שלי" ← "יציאה מכל המכשירים האחרים".',
    input_schema: { type: 'object', properties: {} },
    run: async () => ({ sessions: (await call('GET /api/sessions')).sessions.map(sessionBrief) }),
  });
  if (!can(me, 'users.manage')) return tools;
  const findUser = async q => {
    const text = String(q ?? '').trim();
    const rows = (await db.query('SELECT id, display_name, username, role FROM users WHERE deleted_at IS NULL ORDER BY display_name')).rows;
    const hit = rows.find(u => u.id === text) ?? rows.find(u => u.display_name === text || u.username === text) ?? rows.find(u => u.display_name.includes(text));
    if (!hit) throw new Error(`משתמש לא נמצא: ${text.slice(0, 40)}. המשתמשים: ${rows.map(u => u.display_name).slice(0, 40).join(', ')}`);
    return hit;
  };
  tools.push({
    name: 'user_security', label: async input => `בודק את החיבורים של ${input.user ?? 'המשתמש'}`,
    description: 'למנהל: איפה משתמש מחובר עכשיו, אילו מפתחות גישה (טביעת אצבע) יש לו, ואילו חיבורי Claude / ChatGPT. user: שם או מזהה.',
    input_schema: { type: 'object', properties: { user: { type: 'string' } }, required: ['user'] },
    run: async input => {
      const u = await findUser(input.user);
      const r = await call('GET /api/users/security', { query: { id: u.id } });
      return { user: r.user.name, sessions: r.sessions.map(sessionBrief), passkeys: r.passkeys.map(passkeyBrief), connectors: r.connectors };
    },
  });
  if (!propose) return tools;
  // revoking the tablets takes devices.manage besides users.manage (src/account-security.mjs answers 403 without it)
  const mayRevokeDevices = can(me, 'devices.manage');
  tools.push({
    name: 'propose_user_signout', label: async input => `מכין ניתוק של ${input.user ?? 'משתמש'} לאישורך`,
    description: 'הצעה לנתק משתמש מכל המכשירים (המנהל מאשר בכרטיס). ' + (mayRevokeDevices
      ? 'revoke_devices: גם ביטול הטאבלטים שהוא מחובר בהם (רק כשהמכשיר עצמו נגנב או אבד; האפליקציה בהם, מגרסה 1.6.2, תנסה קודם לשלוח את מה שממתין ואחר כך תמחק את הנתונים המקומיים, כולל הרישומים של כל הרושמים בטאבלט; גרסה ישנה יותר לא מוחקת כלום, והכרטיס אומר לכל טאבלט מה יקרה). '
      : 'ביטול הטאבלטים שהוא מחובר בהם דורש הרשאת ניהול טאבלטים, ואין אותה למשתמש הזה: הניתוק לא מבטל טאבלטים (revoke_devices לא משנה דבר). ')
      + 'include_connectors: גם חיבורי Claude / ChatGPT.',
    input_schema: { type: 'object', properties: { user: { type: 'string' }, revoke_devices: { type: 'boolean' }, include_connectors: { type: 'boolean' } }, required: ['user'] },
    run: async input => {
      const u = await findUser(input.user);
      const r = await call('GET /api/users/security', { query: { id: u.id } });
      // APK 1.6.2 review: without devices.manage the tablets were offered (each as "(דפדפן)": the route hides their app then), and
      // only the approval answered 403. Now they are not revoked, and the card says why.
      const asked = input.revoke_devices === true;
      const revoke = asked && r.canRevokeDevices === true;
      return propose('security', { route: 'POST /api/users/signout', body: { id: u.id, revokeDevices: revoke, includeConnectors: input.include_connectors === true } },
        { title: 'ניתוק מכל המכשירים', icon: 'logout', to: u.display_name,
          fields: [['חיבורים פעילים', String(r.sessions.length)], ['רישומים שכבר נעשו', revoke ? 'הטאבלטים יבוטלו: רישום שנחתם בהם מעכשיו יידחה' : 'נשארים תקפים'],
            ...(asked && !revoke ? [['הטאבלטים', 'לא יבוטלו: ביטול טאבלטים דורש הרשאת ניהול טאבלטים']] : []),
            // APK 1.6.2: what the app on each revoked tablet does with what it keeps, by its version (the same wording as the security
            // screen, public/revoke-text.mjs): the tablets of his sessions not signed out yet, each once
            ...(revoke && revokedTablets(r).length ? [['בטאבלטים שיבוטלו', revokeManyText(revokedTablets(r))]] : []),
            ...(input.include_connectors ? [['Claude / ChatGPT', 'מנותקים גם הם']] : [])], confirm: 'מאשר ומנתק' });
    },
  });
  tools.push({
    name: 'propose_user_rename', label: async input => `מכין שינוי שם ל${input.user ?? 'משתמש'} לאישורך`,
    description: 'הצעה לשנות שם לתצוגה ו/או שם משתמש של איש צוות (המנהל מאשר בכרטיס).',
    input_schema: { type: 'object', properties: { user: { type: 'string' }, new_name: { type: 'string' }, new_username: { type: 'string' } }, required: ['user'] },
    run: async input => {
      const u = await findUser(input.user);
      const body = { id: u.id, ...(input.new_name ? { displayName: String(input.new_name).slice(0, 80) } : {}), ...(input.new_username !== undefined ? { username: String(input.new_username).slice(0, 40) } : {}) };
      return propose('security', { route: 'POST /api/users/rename', body },
        { title: 'שינוי שם של משתמש', icon: 'edit', to: u.display_name,
          fields: [...(body.displayName ? [['שם חדש', body.displayName]] : []), ...(body.username !== undefined ? [['שם משתמש חדש', body.username || '(בלי)']] : [])], confirm: 'מאשר ומשנה' });
    },
  });
  tools.push({
    name: 'propose_passkey_remove', label: () => 'מכין הסרה של מפתח גישה לאישורך',
    description: 'הצעה להסיר מפתח גישה של משתמש (למשל טלפון שאבד). passkey_id מתוך user_security.',
    input_schema: { type: 'object', properties: { user: { type: 'string' }, passkey_id: { type: 'string' } }, required: ['user', 'passkey_id'] },
    run: async input => {
      const u = await findUser(input.user);
      const r = await call('GET /api/users/security', { query: { id: u.id } });
      const p = r.passkeys.find(x => x.id === String(input.passkey_id));
      if (!p) throw new Error('המפתח לא נמצא אצל המשתמש הזה');
      return propose('security', { route: 'POST /api/passkeys/remove', body: { id: p.id } },
        { title: 'הסרת מפתח גישה', icon: 'trash', to: u.display_name, fields: [['המפתח', p.name], ['נוצר', when(p.createdAt)], ['שימוש אחרון', when(p.lastUsedAt)]], confirm: 'מאשר ומסיר' });
    },
  });
  return tools;
}
