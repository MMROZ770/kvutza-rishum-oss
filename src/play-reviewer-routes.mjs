// Round 22: the admin's part of the Google Play reviewer account (src/play-reviewer.mjs), in the users screen.
// On / off, which user is the account, its test group, its username, and its password (16 characters and more, a hash only).
// Only the admin sees and changes it. On / off and the state are also tools (MCP and the internal assistant), with the same
// rule; the password is set only on the screen: it has no tool, and its route refuses anything that is not the screen itself,
// so the password never passes through an AI. Turning the account off ends all its sessions. Everything is written in the log
// (the sign-ins log: auth.reviewer_*), never the password.
import { audit } from './store.mjs';
import { hashPassword } from './security.mjs';
import { revokeSessions } from './account-security.mjs';
import { REVIEWER_KEY, REVIEWER_MIN_PASSWORD, reviewerConfig } from './play-reviewer.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const onlyAdmin = me => {
  if (!me) throw fail(401, 'לא מחובר');
  if (me.role !== 'admin' || me.reviewer) throw fail(403, 'רק האדמין רואה ומשנה את חשבון הבודקים של Google Play');
};
const USERNAME_RE = /^[\p{L}\p{N}._ -]+$/u;

async function saveConfig(q, cfg) {
  const value = { enabled: cfg.enabled === true, userId: cfg.userId ?? null, groupId: cfg.groupId ?? null, passwordAt: cfg.passwordAt ?? null };
  await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [REVIEWER_KEY, JSON.stringify(value)]);
}

export function playReviewerRoutes({ db, now = () => new Date() }) {
  /** the state for the screen and the tools: nothing secret (no hash, no password) */
  async function state() {
    const cfg = await reviewerConfig(db);
    const user = cfg.userId ? (await db.query(`SELECT u.id, u.display_name, u.username, u.role, u.is_active, u.deleted_at IS NOT NULL AS deleted, u.password_hash IS NOT NULL AS has_password,
        (SELECT max(created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login,
        (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.ended_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions
      FROM users u WHERE u.id = $1`, [cfg.userId])).rows[0] ?? null : null;
    const group = cfg.groupId ? (await db.query('SELECT id, name FROM registration_groups WHERE id = $1', [cfg.groupId])).rows[0] ?? null : null;
    const candidates = (await db.query("SELECT id, display_name, username FROM users WHERE deleted_at IS NULL AND is_active AND role = 'readonly' ORDER BY display_name")).rows;
    const groups = (await db.query(`SELECT g.id, g.name, (SELECT count(*)::int FROM students s WHERE s.group_id = g.id AND s.deleted_at IS NULL) AS students
      FROM registration_groups g ORDER BY g.sort_order, g.name`)).rows;
    const usable = !!user && user.is_active && !user.deleted;
    return {
      enabled: cfg.enabled, userId: cfg.userId, userName: user?.display_name ?? null, username: user?.username ?? null, userUsable: usable,
      groupId: cfg.groupId, groupName: group?.name ?? null,
      // a password counts only when it was set here, for this user (a password from before, or from another form, does not)
      passwordSet: !!cfg.passwordAt && !!user?.has_password, passwordAt: cfg.passwordAt, minPassword: REVIEWER_MIN_PASSWORD,
      lastLogin: user?.last_login ?? null, activeSessions: user?.active_sessions ?? 0,
      candidates: candidates.map(u => ({ id: u.id, name: u.display_name, username: u.username ?? null })),
      groups: groups.map(g => ({ id: g.id, name: g.name, students: g.students })),
    };
  }

  return {
    'GET /api/play-reviewer': async ({ me }) => { onlyAdmin(me); return state(); },

    // { enabled?, userId?, groupId?, username? }: whatever is sent changes; whatever is left out stays
    'POST /api/play-reviewer': async ({ me, body = {} }) => {
      onlyAdmin(me);
      const before = await reviewerConfig(db);
      const next = { ...before };
      if (body.userId !== undefined) {
        const id = body.userId == null || body.userId === '' ? null : String(body.userId);
        if (id) {
          const u = (await db.query('SELECT id, role, is_active FROM users WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
          if (!u) throw fail(404, 'המשתמש לא נמצא');
          if (id === me.id) throw fail(400, 'אי אפשר לבחור את החשבון של עצמך כחשבון הבודקים');
          if (u.role !== 'readonly') throw fail(400, 'חשבון הבודקים הוא משתמש ייעודי בתפקיד "קריאה בלבד". צרו משתמש כזה ברשימת המשתמשים ובחרו אותו כאן.');
          if (!u.is_active) throw fail(400, 'המשתמש הזה מושבת');
        }
        if (id !== before.userId) { next.userId = id; next.passwordAt = null; next.enabled = false; }
      }
      if (body.groupId !== undefined) {
        const gid = body.groupId == null || body.groupId === '' ? null : String(body.groupId);
        if (gid && !(await db.query('SELECT 1 FROM registration_groups WHERE id = $1', [gid])).rows.length) throw fail(404, 'הקבוצה לא נמצאה');
        next.groupId = gid;
      }
      let username;
      if (body.username !== undefined) {
        if (!next.userId) throw fail(400, 'קודם בוחרים את המשתמש של חשבון הבודקים');
        username = String(body.username ?? '').trim().replace(/\s+/g, ' ') || null;
        if (!username) throw fail(400, 'לחשבון הבודקים צריך שם משתמש');
        if (username.length < 2 || username.length > 40 || username.includes('@') || !USERNAME_RE.test(username)) throw fail(400, 'שם המשתמש יכול לכלול אותיות בעברית או באנגלית, ספרות, נקודה, מקף או רווח (2 עד 40 תווים, בלי @). לבודקים של Google: באנגלית.');
        const taken = (await db.query('SELECT display_name FROM users WHERE deleted_at IS NULL AND lower(username) = lower($1) AND id <> $2', [username, next.userId])).rows[0];
        if (taken) throw fail(409, `שם המשתמש כבר תפוס (${taken.display_name})`);
      }
      if (body.enabled !== undefined) next.enabled = body.enabled === true;
      if (next.enabled) {
        const u = next.userId ? (await db.query('SELECT username, is_active, password_hash IS NOT NULL AS has_password FROM users WHERE id = $1 AND deleted_at IS NULL', [next.userId])).rows[0] : null;
        const missing = [!u && 'המשתמש', !next.groupId && 'קבוצת הבדיקה', !(username ?? u?.username) && 'שם המשתמש', !(next.passwordAt && u?.has_password) && 'סיסמה'].filter(Boolean);
        if (missing.length) throw fail(400, `אי אפשר להדליק לפני שנקבעו: ${missing.join(', ')}`);
        if (!u.is_active) throw fail(400, 'המשתמש של חשבון הבודקים מושבת');
      }
      let ended = 0;
      await db.tx(async q => {
        await saveConfig(q, next);
        if (next.userId) await q.query(`UPDATE users SET can_change_password = false, must_change_password = false${username ? ', username = $2' : ''} WHERE id = $1`,
          username ? [next.userId, username] : [next.userId]);
        // a user that is no longer the account goes back to what was saved for it: its open sessions end now. And the user that
        // becomes the account starts clean: whatever sessions it had from before end too.
        if (before.userId && before.userId !== next.userId) ended += (await revokeSessions(q, { userId: before.userId, by: me.id, includeConnectors: true })).sessions;
        if (next.userId && before.userId !== next.userId) ended += (await revokeSessions(q, { userId: next.userId, by: me.id, includeConnectors: true })).sessions;
        // turned off: every session of the account ends (a phone or a browser signed in to it is signed out at its next request)
        if (before.enabled && !next.enabled && next.userId && next.userId === before.userId) ended += (await revokeSessions(q, { userId: next.userId, by: me.id, includeConnectors: true })).sessions;
        if (before.enabled !== next.enabled) {
          await audit(q, { userId: me.id, action: next.enabled ? 'auth.reviewer_on' : 'auth.reviewer_off', entity: 'user', entityId: next.userId ?? before.userId, after: next.enabled ? { groupId: next.groupId } : { sessionsEnded: ended } });
        }
        const changed = before.userId !== next.userId || before.groupId !== next.groupId || username !== undefined;
        if (changed) {
          await audit(q, { userId: me.id, action: 'auth.reviewer_config', entity: 'user', entityId: next.userId ?? before.userId,
            before: { userId: before.userId, groupId: before.groupId }, after: { userId: next.userId, groupId: next.groupId, ...(username !== undefined ? { username } : {}) } });
        }
      });
      return { ...(await state()), sessionsEnded: ended };
    },

    // the password: typed by the admin on the screen only (never a tool, never through the assistant or an MCP connection)
    'POST /api/play-reviewer/password': async ({ me, body = {}, req, res }) => {
      onlyAdmin(me);
      // the screen's own request carries its origin (src/server.mjs checks it); the assistant, a card it proposed and MCP never do
      if (!res || !req?.headers?.origin || me.mcp) throw fail(403, 'את הסיסמה של חשבון הבודקים קובעים רק במסך המשתמשים, לא דרך AI או חיבור חיצוני.');
      const cfg = await reviewerConfig(db);
      if (!cfg.userId) throw fail(400, 'קודם בוחרים את המשתמש של חשבון הבודקים');
      const password = typeof body.password === 'string' ? body.password : '';
      if ([...password].length < REVIEWER_MIN_PASSWORD) throw fail(400, `הסיסמה צריכה לכלול לפחות ${REVIEWER_MIN_PASSWORD} תווים`);
      if (password.length > 200) throw fail(400, 'הסיסמה ארוכה מדי (עד 200 תווים)');
      const hash = await hashPassword(password);
      const at = now().toISOString();
      let ended = 0;
      await db.tx(async q => {
        const r = await q.query('UPDATE users SET password_hash = $2, must_change_password = false, can_change_password = false WHERE id = $1 AND deleted_at IS NULL RETURNING id', [cfg.userId, hash]);
        if (!r.rows.length) throw fail(404, 'המשתמש של חשבון הבודקים לא נמצא');
        ended = (await revokeSessions(q, { userId: cfg.userId, by: me.id, includeConnectors: true })).sessions;
        await saveConfig(q, { ...cfg, passwordAt: at });
        await audit(q, { userId: me.id, action: 'auth.reviewer_password', entity: 'user', entityId: cfg.userId, after: { sessionsEnded: ended } });
      });
      return { ok: true, passwordAt: at, sessionsEnded: ended };
    },
  };
}

// ===== tools: on / off and the state (no password tool, on purpose) =====

const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const brief = r => ({ enabled: r.enabled, user: r.userId ? { id: r.userId, name: r.userName, username: r.username, usable: r.userUsable } : null,
  group: r.groupId ? { id: r.groupId, name: r.groupName } : null, passwordSet: r.passwordSet, passwordAt: r.passwordAt, lastLogin: r.lastLogin, activeSessions: r.activeSessions,
  candidates: r.candidates, groups: r.groups });
const ABOUT = 'חשבון הבודקים של Google Play: חשבון אחד שנכנס בשם משתמש וסיסמה (דרך "Reviewer sign-in" במסך הכניסה) ורואה רק את קבוצת הבדיקה, בקריאה בלבד. מדליקים לפני ששולחים גרסה לבדיקה של Google, ומכבים כשהבדיקה מסתיימת (הכיבוי מנתק את כל החיבורים שלו). את הסיסמה קובע האדמין רק במסך המשתמשים, ואין לה כלי.';

/** MCP (src/mcp.mjs): only for the admin ('role:admin') */
export function playReviewerMcpTools() {
  return [
    { name: 'play_reviewer_status', title: 'חשבון הבודקים של Google Play', description: `${ABOUT} מחזיר: דלוק או כבוי, המשתמש ושם המשתמש, קבוצת הבדיקה, האם נקבעה סיסמה ומתי, כניסה אחרונה וחיבורים פעילים, ואת המשתמשים (קריאה בלבד) והקבוצות שאפשר לבחור.`,
      perm: 'role:admin', input: obj({}), run: async (_a, api) => brief(await api.call('GET /api/play-reviewer')) },
    { name: 'play_reviewer_set', title: 'הדלקה או כיבוי של חשבון הבודקים', description: `${ABOUT} enabled: true מדליק (רק אחרי שנקבעו משתמש, קבוצה, שם משתמש וסיסמה), false מכבה ומנתק. אפשר גם לקבוע userId (משתמש בתפקיד קריאה בלבד, מ־play_reviewer_status), groupId (קבוצת הבדיקה) ו־username (באנגלית, בלי @). החלפת המשתמש מכבה את החשבון ומבטלת את הסיסמה שנקבעה.`,
      perm: 'role:admin', write: true, idempotent: true,
      input: obj({ enabled: { type: 'boolean' }, userId: s('מזהה המשתמש של חשבון הבודקים'), groupId: s('מזהה קבוצת הבדיקה'), username: s('שם המשתמש לכניסה, באנגלית') }),
      run: async (a, api) => brief(await api.call('POST /api/play-reviewer', { body: a })) },
  ];
}

/** the internal assistant (src/ai.mjs): the state at once, a change as a card the admin approves (always a card) */
export function playReviewerAiTools({ me, propose, routes }) {
  if (me?.role !== 'admin' || me.reviewer || !routes?.['GET /api/play-reviewer']) return [];
  const call = (key, body = {}) => routes[key]({ me, url: new URL(`http://local${key.split(' ')[1]}`), body, req: { headers: {} }, res: null, ip: 'ai' });
  const tools = [{
    name: 'play_reviewer_status', label: () => 'בודק את חשבון הבודקים של Google Play',
    description: `${ABOUT} דלוק או כבוי, המשתמש, קבוצת הבדיקה, האם נקבעה סיסמה, כניסה אחרונה וחיבורים פעילים.`,
    input_schema: { type: 'object', properties: {} },
    run: async () => brief(await call('GET /api/play-reviewer')),
  }];
  if (!propose) return tools;
  tools.push({
    name: 'propose_play_reviewer', label: input => (input.enabled === false ? 'מכין כיבוי של חשבון הבודקים לאישורך' : 'מכין שינוי בחשבון הבודקים לאישורך'),
    description: `${ABOUT} הצעה להדליק (enabled: true) או לכבות (enabled: false) את החשבון, ואפשר גם לקבוע user (שם או מזהה של משתמש בתפקיד קריאה בלבד), group (שם או מזהה של קבוצת הבדיקה) ו־username. לא קורה דבר עד שהאדמין מאשר בכרטיס. סיסמה: רק במסך המשתמשים, אל תציע ואל תבקש אותה.`,
    input_schema: { type: 'object', properties: { enabled: { type: 'boolean' }, user: { type: 'string' }, group: { type: 'string' }, username: { type: 'string' } } },
    run: async input => {
      const r = await call('GET /api/play-reviewer');
      const body = {};
      const fields = [];
      if (input.user != null && input.user !== '') {
        const q = String(input.user).trim();
        const u = r.candidates.find(x => x.id === q) ?? r.candidates.find(x => x.name === q || x.username === q) ?? r.candidates.find(x => x.name.includes(q));
        if (!u) throw new Error(`לא נמצא משתמש בתפקיד קריאה בלבד בשם ${q.slice(0, 40)}. האפשרויות: ${r.candidates.map(x => x.name).join(', ') || 'אין (צריך ליצור משתמש כזה קודם)'}`);
        body.userId = u.id; fields.push(['המשתמש', u.name]);
      }
      if (input.group != null && input.group !== '') {
        const q = String(input.group).trim();
        const g = r.groups.find(x => x.id === q) ?? r.groups.find(x => x.name === q) ?? r.groups.find(x => x.name.includes(q));
        if (!g) throw new Error(`הקבוצה לא נמצאה: ${q.slice(0, 40)}`);
        body.groupId = g.id; fields.push(['קבוצת הבדיקה', `${g.name} (${g.students} תלמידים)`]);
      }
      if (input.username != null && input.username !== '') { body.username = String(input.username).trim().slice(0, 40); fields.push(['שם משתמש', body.username]); }
      if (typeof input.enabled === 'boolean') { body.enabled = input.enabled; fields.push(['מצב', input.enabled ? 'דלוק: הבודקים של Google יכולים להיכנס' : `כבוי: ${r.activeSessions ? `${r.activeSessions} חיבורים יסתיימו` : 'אין חיבורים פעילים'}`]); }
      if (!fields.length) throw new Error('לא נבחר שום שינוי');
      return propose('play_reviewer', { route: 'POST /api/play-reviewer', body },
        { title: 'חשבון הבודקים של Google Play', icon: 'shield', to: r.userName ?? 'חשבון הבודקים', fields, confirm: 'מאשר', alwaysConfirm: true });
    },
  });
  return tools;
}
