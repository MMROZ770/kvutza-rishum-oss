// הגדרות לכל קבוצת רישום: חובת הצהרה, סף ההצהרה, מתי רישום נחשב איחור, מתי סדר נחשב שהתקיים, וחלון הרישום לכל סדר.
// אדמין ומנהל קובעים לכל הקבוצות. משגיח / רב כיתה קובע רק לקבוצות שלו (הקבוצות שהוגדרו לו בהיקף, user_scopes).
// round 22: whoever manages the settings (settings.manage: the admin and the manager by default) also creates a group, renames it,
// and marks it a test group (registration_groups.is_test, src/test-groups.mjs). The same routes serve the screen (רושמים ←
// הגדרות לקבוצות), the internal assistant and MCP (the tools at the end of this file), with the same permission.
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { newId } from './security.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const cleanName = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const NAME_MAX = 60;
/** the group's name, checked: 2 to 60 characters, and no other group by that name */
async function checkedName(q, raw, exceptId = null) {
  const name = cleanName(raw);
  if (name.length < 2 || name.length > NAME_MAX) throw fail(400, `שם הקבוצה צריך לכלול 2 עד ${NAME_MAX} תווים`);
  const taken = (await q.query('SELECT id FROM registration_groups WHERE lower(name) = lower($1) AND ($2::text IS NULL OR id <> $2)', [name, exceptId])).rows[0];
  if (taken) throw fail(409, `כבר יש קבוצת רישום בשם "${name}"`);
  return name;
}
const needManage = me => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, 'settings.manage')) throw fail(403, 'יצירה ושינוי שם של קבוצת רישום: רק למי שמנהל את ההגדרות (אדמין או מנהל)'); };

/** הקבוצות שהמשתמש מנהל: הכל למי שמנהל הגדרות, אחרת הקבוצות שבהיקף שלו */
export async function managedGroups(db, me) {
  if (!me) return [];
  const all = (await db.query('SELECT id FROM registration_groups ORDER BY sort_order')).rows.map(r => String(r.id));
  if (can(me, 'settings.manage')) return all;
  if (!can(me, 'groups.settings')) return [];
  const mine = me.scopes?.groups ?? new Set();
  return all.filter(id => mine.has(id));
}

const intOrNull = (v, min, max) => (v === '' || v == null ? null : Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : undefined);

export function groupSettingsRoutes({ db }) {
  return {
    'GET /api/group-settings': async ({ me }) => {
      const ids = new Set(await managedGroups(db, me));
      if (!ids.size && !can(me, 'settings.manage')) throw fail(403, 'אין קבוצות שאתה מנהל');
      const groups = (await db.query(`SELECT g.id, g.name, g.declaration_required, g.declaration_threshold, g.late_after_minutes, g.threshold_kind, g.threshold_value, g.is_test,
          (SELECT count(*)::int FROM students s WHERE s.group_id = g.id AND s.deleted_at IS NULL) AS students
        FROM registration_groups g ORDER BY g.sort_order, g.name`)).rows.filter(g => ids.has(String(g.id)));
      const rules = await getSetting(db, 'registration_window_rules', []);
      const lateRules = await getSetting(db, 'late_rules', []);
      const sedarim = (await db.query('SELECT id, name, late_after_minutes FROM sedarim WHERE is_active AND NOT is_one_time ORDER BY sort_order')).rows;
      return {
        all: can(me, 'settings.manage'),
        canCreate: can(me, 'settings.manage'),   // round 22: a new group, a new name, a test group
        general: {
          declaration: (await getSetting(db, 'declaration', null))?.mode ?? 'required',
          lateAfterMinutes: Number(await getSetting(db, 'late_after_minutes', 15)),
          window: await getSetting(db, 'registration_window', { mode: 'after_end', minutes: 10 }),
          threshold: await getSetting(db, 'default_threshold', { kind: 'count', value: 15 }),
        },
        sedarim: sedarim.map(s => ({ id: s.id, name: s.name, lateAfterMinutes: s.late_after_minutes })),
        groups: groups.map(g => ({
          id: g.id, name: g.name, isTest: g.is_test === true, students: g.students ?? 0, declarationRequired: g.declaration_required, declarationThreshold: g.declaration_threshold == null ? null : Number(g.declaration_threshold),
          lateAfterMinutes: g.late_after_minutes, held: g.threshold_kind === 'inherit' || !g.threshold_kind ? null : { kind: g.threshold_kind, value: Number(g.threshold_value) },
          windowRules: (Array.isArray(rules) ? rules : []).filter(r => r.groupId === g.id).map(r => ({ sederId: r.sederId, mode: r.mode, minutes: r.minutes })),
          // מתי איחור לכל סדר בנפרד בקבוצה הזו (ריק = כמו הקבוצה). -1 = אף פעם
          lateRules: (Array.isArray(lateRules) ? lateRules : []).filter(r => r.groupId === g.id).map(r => ({ sederId: r.sederId, minutes: r.minutes })),
        })),
      };
    },

    /**
     * round 22: a new registration group { name, isTest? }. It comes last in the order, with every setting "like the general one".
     * A new mashgiach's scope does not include it until the admin adds it in the users screen.
     */
    'POST /api/settings/groups/create': async ({ me, body = {} }) => {
      needManage(me);
      if (body.isTest !== undefined && typeof body.isTest !== 'boolean') throw fail(400, 'קבוצת בדיקה: true או false');
      const id = `g_${newId(8)}`;
      let created;
      await db.tx(async q => {
        const name = await checkedName(q, body.name);
        const order = Number((await q.query('SELECT COALESCE(max(sort_order), 0) AS m FROM registration_groups')).rows[0].m) + 1;
        await q.query('INSERT INTO registration_groups (id, name, sort_order, is_test) VALUES ($1, $2, $3, $4)', [id, name, order, body.isTest === true]);
        created = { id, name, isTest: body.isTest === true, sortOrder: order };
        await audit(q, { userId: me.id, action: 'group.create', entity: 'registration_group', entityId: id, after: { name, isTest: created.isTest } });
      });
      return { ok: true, group: created };
    },

    /** round 22: a new name and / or the test-group mark { groupId, name?, isTest? }. Whatever is left out stays. */
    'POST /api/settings/groups/update': async ({ me, body = {} }) => {
      needManage(me);
      const groupId = String(body.groupId ?? '');
      if (body.isTest !== undefined && typeof body.isTest !== 'boolean') throw fail(400, 'קבוצת בדיקה: true או false');
      if (body.name === undefined && body.isTest === undefined) throw fail(400, 'לא נשלח שום שינוי (name או isTest)');
      let after;
      await db.tx(async q => {
        const before = (await q.query('SELECT id, name, is_test FROM registration_groups WHERE id = $1', [groupId])).rows[0];
        if (!before) throw fail(404, 'הקבוצה לא נמצאה');
        const name = body.name === undefined ? before.name : await checkedName(q, body.name, groupId);
        const isTest = body.isTest === undefined ? before.is_test === true : body.isTest;
        after = { id: groupId, name, isTest };
        if (name === before.name && isTest === (before.is_test === true)) return;
        await q.query('UPDATE registration_groups SET name = $2, is_test = $3 WHERE id = $1', [groupId, name, isTest]);
        await audit(q, { userId: me.id, action: 'group.update', entity: 'registration_group', entityId: groupId,
          before: { name: before.name, isTest: before.is_test === true }, after: { name, isTest } });
      });
      return { ok: true, group: after };
    },

    /** שמירה של קבוצה אחת. שדה שלא נשלח לא משתנה. */
    'POST /api/group-settings/save': async ({ me, body }) => {
      const groupId = String(body?.groupId ?? '');
      if (!(await managedGroups(db, me)).includes(groupId)) throw fail(403, 'אפשר לשנות רק את הקבוצות שלך');
      const before = (await db.query('SELECT declaration_required, declaration_threshold, late_after_minutes, threshold_kind, threshold_value FROM registration_groups WHERE id = $1', [groupId])).rows[0];
      if (!before) throw fail(404, 'הקבוצה לא נמצאה');
      const set = {};
      if ('declarationRequired' in body) {
        if (![true, false, null].includes(body.declarationRequired)) throw fail(400, 'ערך לא תקין לחובת ההצהרה');
        set.declaration_required = body.declarationRequired;
      }
      if ('declarationThreshold' in body) {
        const n = intOrNull(body.declarationThreshold, 0, 500);
        if (n === undefined) throw fail(400, 'סף ההצהרה הוא מספר בין 0 ל־500');
        set.declaration_threshold = n;
      }
      if ('lateAfterMinutes' in body) {
        const n = intOrNull(body.lateAfterMinutes, -1, 600);
        if (n === undefined) throw fail(400, 'זמן האיחור הוא מספר דקות בין 0 ל־600 (או "אף פעם")');
        set.late_after_minutes = n;
      }
      if ('held' in body) {
        const h = body.held;
        if (h == null) { set.threshold_kind = 'inherit'; set.threshold_value = null; }
        else {
          const v = Number(h.value);
          if (!['count', 'percent'].includes(h.kind) || !Number.isFinite(v) || v < 0 || (h.kind === 'percent' && v > 100) || v > 1000) throw fail(400, 'הסף של "התקיים רישום" לא תקין');
          set.threshold_kind = h.kind; set.threshold_value = v;
        }
      }
      let rulesAfter = null, lateAfter = null;
      await db.tx(async q => {
        const keys = Object.keys(set);
        if (keys.length) await q.query(`UPDATE registration_groups SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [groupId, ...keys.map(k => set[k])]);
        if (Array.isArray(body.windowRules)) {
          const current = await getSetting(q, 'registration_window_rules', []);
          const others = (Array.isArray(current) ? current : []).filter(r => r.groupId !== groupId);
          const seen = new Set();
          const mine = [];
          for (const r of body.windowRules.slice(0, 60)) {
            const sederId = String(r?.sederId ?? '*'), minutes = Number(r?.minutes);
            if (!['after_end', 'from_start'].includes(r?.mode) || !Number.isInteger(minutes) || minutes < 0 || minutes > 600) throw fail(400, 'כלל חלון רישום לא תקין');
            if (seen.has(sederId)) continue;
            seen.add(sederId);
            mine.push({ sederId, groupId, mode: r.mode, minutes });
          }
          rulesAfter = mine;
          await q.query("INSERT INTO settings (key, value) VALUES ('registration_window_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify([...others, ...mine])]);
        }
        // איחור לכל סדר בנפרד: [{ sederId, minutes }] (minutes ‎-1 = אף פעם). סדר שלא נשלח = כמו ההגדרה של הקבוצה
        if (Array.isArray(body.lateRules)) {
          const known = new Set((await q.query('SELECT id FROM sedarim')).rows.map(r => String(r.id)));
          const current = await getSetting(q, 'late_rules', []);
          const others = (Array.isArray(current) ? current : []).filter(r => r.groupId !== groupId);
          const seen = new Set();
          const mine = [];
          for (const r of body.lateRules.slice(0, 60)) {
            const sederId = String(r?.sederId ?? ''), minutes = Number(r?.minutes);
            if (!known.has(sederId)) throw fail(400, 'סדר לא מוכר בכלל האיחור');
            if (!Number.isInteger(minutes) || minutes < -1 || minutes > 600) throw fail(400, 'זמן האיחור לסדר הוא מספר דקות בין 0 ל־600 (או "אף פעם")');
            if (seen.has(sederId)) continue;
            seen.add(sederId);
            mine.push({ groupId, sederId, minutes });
          }
          lateAfter = mine;
          await q.query("INSERT INTO settings (key, value) VALUES ('late_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify([...others, ...mine])]);
        }
        await audit(q, { userId: me.id, action: 'group.settings', entity: 'registration_group', entityId: groupId, before, after: { ...set, ...(rulesAfter ? { windowRules: rulesAfter } : {}), ...(lateAfter ? { lateRules: lateAfter } : {}) } });
      });
      return { ok: true };
    },
  };
}

// ===== round 22: tools for the internal assistant (src/ai.mjs) and MCP (src/mcp.mjs), with the screen's routes and permission =====
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const ABOUT = 'קבוצת רישום: הקבוצה שהתלמיד רשום בה (לנוכחות, להגדרות ולהיקף של המשגיחים). "קבוצת בדיקה" (isTest): התלמידים שלה לא נכנסים לשום רשימה, סיכום, דוח, גיליון, בוט או הודעה אוטומטית של הצוות. רואים אותם רק חשבון הבודקים של Google Play, מי שבוחר את הקבוצה במפורש בסינון, ומי שפותח תלמיד אחד מהם.';
const brief = g => ({ id: g.id, name: g.name, isTest: g.isTest === true, students: g.students ?? 0 });

/** MCP: create and update need settings.manage (the admin and the manager); reading the groups is group_settings_get / lookups_get */
export function groupMcpTools() {
  return [
    { name: 'registration_group_create', title: 'קבוצת רישום חדשה', description: `${ABOUT} יצירת קבוצה חדשה: name (2 עד 60 תווים, שם שאין לקבוצה אחרת), isTest: true לקבוצת בדיקה. הקבוצה נוספת בסוף הרשימה, וכל ההגדרות שלה כמו ההגדרה הכללית.`,
      perm: 'settings.manage', write: true, input: obj({ name: str('שם הקבוצה'), isTest: { type: 'boolean', description: 'קבוצת בדיקה' } }, ['name']),
      run: (a, api) => api.call('POST /api/settings/groups/create', { body: a }) },
    { name: 'registration_group_update', title: 'שינוי שם של קבוצת רישום, או סימון "קבוצת בדיקה"', description: `${ABOUT} groupId (מ־lookups_get או group_settings_get), name: שם חדש, isTest: true / false. שדה שלא נשלח לא משתנה.`,
      perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ groupId: str('מזהה הקבוצה'), name: str('השם החדש'), isTest: { type: 'boolean', description: 'קבוצת בדיקה' } }, ['groupId']),
      run: (a, api) => api.call('POST /api/settings/groups/update', { body: a }) },
  ];
}

/** the internal assistant: the groups at once (whoever has the group settings), a new group or a change as a card to approve (settings.manage) */
export function groupAiTools({ me, propose, routes }) {
  if (!me || me.reviewer || !routes?.['GET /api/group-settings'] || !(can(me, 'settings.manage') || can(me, 'groups.settings'))) return [];
  const call = (key, body = {}) => routes[key]({ me, url: new URL(`http://local${key.split(' ')[1]}`), body, req: { headers: {} }, res: null, ip: 'ai' });
  const tools = [{
    name: 'registration_groups', label: () => 'בודק את קבוצות הרישום',
    description: `${ABOUT} מחזיר את הקבוצות שהמשתמש מנהל: מזהה, שם, האם קבוצת בדיקה, ומספר התלמידים.`,
    input_schema: { type: 'object', properties: {} },
    run: async () => ({ groups: (await call('GET /api/group-settings')).groups.map(brief), canCreate: can(me, 'settings.manage') }),
  }];
  if (!propose || !can(me, 'settings.manage')) return tools;
  tools.push({
    name: 'propose_registration_group', label: input => (input.group ? 'מכין שינוי בקבוצת רישום לאישורך' : 'מכין קבוצת רישום חדשה לאישורך'),
    description: `${ABOUT} הצעה ליצור קבוצה חדשה (בלי group: name חובה) או לשנות קבוצה קיימת (group: שם או מזהה; name: שם חדש; isTest: true / false). לא קורה דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: { group: { type: 'string', description: 'קבוצה קיימת: שם או מזהה (בלי: קבוצה חדשה)' }, name: { type: 'string' }, isTest: { type: 'boolean' } } },
    run: async input => {
      const fields = [];
      const name = input.name == null ? undefined : cleanName(input.name);
      if (input.group == null || input.group === '') {
        if (!name) throw new Error('לקבוצה חדשה צריך שם');
        fields.push(['שם', name]);
        if (input.isTest === true) fields.push(['קבוצת בדיקה', 'כן: התלמידים שלה לא ייכנסו לרשימות, לסיכומים ולהודעות האוטומטיות']);
        return propose('registration_group', { route: 'POST /api/settings/groups/create', body: { name, isTest: input.isTest === true } },
          { title: 'קבוצת רישום חדשה', icon: 'users', to: name, fields, confirm: 'יצירה' });
      }
      const q = String(input.group).trim();
      const groups = (await call('GET /api/group-settings')).groups;
      const g = groups.find(x => x.id === q) ?? groups.find(x => x.name === q) ?? groups.find(x => x.name.includes(q));
      if (!g) throw new Error(`הקבוצה לא נמצאה: ${q.slice(0, 40)}`);
      const body = { groupId: g.id };
      if (name && name !== g.name) { body.name = name; fields.push(['שם חדש', `${g.name} ← ${name}`]); }
      if (typeof input.isTest === 'boolean' && input.isTest !== g.isTest) {
        body.isTest = input.isTest;
        fields.push(['קבוצת בדיקה', input.isTest ? `כן: ${g.students} התלמידים שלה ייצאו מהרשימות, מהסיכומים ומההודעות האוטומטיות` : 'לא: התלמידים שלה יחזרו לכל הרשימות']);
      }
      if (!fields.length) throw new Error('לא נבחר שום שינוי');
      return propose('registration_group', { route: 'POST /api/settings/groups/update', body }, { title: 'שינוי בקבוצת רישום', icon: 'users', to: g.name, fields, confirm: 'מאשר' });
    },
  });
  return tools;
}
