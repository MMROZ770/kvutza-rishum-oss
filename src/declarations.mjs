// הצהרת הרושם בסיום הרישום, וספירת הרישומים של כל רושם (לחישוב שכר).
// הרושם לוחץ "סיימתי לרשום", בוחר או מקליד את שמו, חותם באצבע ושומר. אפשר להמשיך לרשום גם אחרי החתימה.
// כשההצהרה נדרשת (ההגדרה declaration.mode = 'required', מהתאריך declaration.from), סדר שאף רושם לא חתם עליו לא נספר:
// הרישום שלו מוצג במערכת הרישום, ובאזור האישי מוצג "לא התקיים רישום". ראה computeSlot ב־attendance.mjs.
import { audit, getSetting } from './store.mjs';
import { can, canAccessStudent, SCOPED_ROLES } from './permissions.mjs';
import { addDays, hebrewDate, localDate } from './schedule.mjs';
import { requiredFor, signatureUnits, registeredSql, isRegistrarRole } from './declaration-rule.mjs';
import { testFree } from './test-groups.mjs';   // round 22: a test group's marks are not counted (src/test-groups.mjs)

const fail = (status, message) => Object.assign(new Error(message), { status });
/**
 * רושם (מי שלא רואה פרטי תלמידים ולא מנהל הצהרות) מקבל על הצהרות רק את מה שנוגע לו: ההצהרות שלו ושל הקבוצות שלו.
 * בלי זה הוא היה רואה מי חתם בכל קבוצה אחרת, כמה נרשמו בה, ומזהים פנימיים של משתמשים ומכשירים.
 */
const narrow = me => !!me && !can(me, 'students.view_full') && !can(me, 'declaration.manage');
const groupInScope = (me, groupId) => canAccessStudent(me, { id: '', groupId, classIds: [] });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;

export const DEFAULT_DECLARATION = Object.freeze({
  mode: 'required',                    // required = חובה · optional = אפשר · off = כבוי
  from: null,                          // מאיזה תאריך סדר בלי הצהרה לא נספר (בלי תאריך: ההצהרה נאספת, והספירה לא תלויה בה)
  text: 'אני מצהיר שסיימתי לעבור בכל רחבי 770, כולל בזאל למעלה ובעזרת נשים קינגסטון, ורשמתי את הנוכחות של כל התלמידים שראיתי, ולמיטב ידיעתי לא נשארו עוד תלמידים שראיתי בסדר ולא רשמתי.',
  names: ['ישראל גד פלדיני', 'מ"מ גרייזמאן', 'משה קסטל', 'לוי סלונים'],
  backDays: 0,                         // השלמת הצהרה לסדרים קודמים: 0 = רק באותו יום (ברירת המחדל)
});

/** ההגדרה כפי שהיא בתוקף, עם ברירות המחדל */
export async function declarationSetting(db) {
  const raw = await getSetting(db, 'declaration', null);
  const s = { ...DEFAULT_DECLARATION, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!['required', 'optional', 'off'].includes(s.mode)) s.mode = 'required';
  s.names = Array.isArray(s.names) ? s.names.map(String).filter(Boolean).slice(0, 60) : [...DEFAULT_DECLARATION.names];
  s.from = validDate(s.from) ? s.from : null;
  s.text = String(s.text || DEFAULT_DECLARATION.text).slice(0, 1200);
  s.backDays = Number.isInteger(s.backDays) && s.backDays >= 0 && s.backDays <= 7 ? s.backDays : 0;
  // round 13: every registrar has his own account and code, so by default the declaration is signed in his own name (not editable)
  s.nameEditable = s.nameEditable === true;
  return s;
}

const cleanName = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** הסף שממנו אפשר להצהיר: מספר הרישומים (נוכח או איחור) שנדרש כדי שסדר ייחשב. null = אין סף מספרי. */
async function thresholdCount(db) {
  const t = await getSetting(db, 'default_threshold', { kind: 'count', value: 15 });
  return t?.kind === 'count' && Number(t.value) > 0 ? Number(t.value) : null;
}

/**
 * סף ההצהרה של קבוצת רישום: כמה נוכחים (נוכח או איחור) מהקבוצה צריך לפני שאפשר להצהיר עליה.
 * declaration_threshold של הקבוצה; אחרת הסף של "התקיים רישום" של הקבוצה; אחרת ברירת המחדל של המערכת. null = אין סף.
 */
export async function groupThreshold(db, groupId) {
  const g = (await db.query('SELECT threshold_kind, threshold_value, declaration_threshold FROM registration_groups WHERE id = $1', [groupId])).rows[0];
  if (!g) return thresholdCount(db);
  if (g.declaration_threshold != null) return Number(g.declaration_threshold) > 0 ? Number(g.declaration_threshold) : null;
  let t = g.threshold_kind === 'count' || g.threshold_kind === 'percent' ? { kind: g.threshold_kind, value: Number(g.threshold_value) } : await getSetting(db, 'default_threshold', { kind: 'count', value: 15 });
  if (!(Number(t?.value) > 0)) return null;
  if (t.kind !== 'percent') return Number(t.value);
  const members = (await db.query('SELECT count(*)::int AS n FROM students WHERE group_id = $1 AND deleted_at IS NULL AND (exit_on IS NULL OR exit_on > CURRENT_DATE)', [groupId])).rows[0].n;
  return Math.max(1, Math.ceil((Number(t.value) / 100) * members));
}

/**
 * round 23: every group's declaration threshold now ({ groupId: n }, only groups that have one; '' = the general one, for students
 * without a group), for the signature rule: a declaration that arrived below the threshold (threshold_pending) holds only where the
 * group's marks reach it (src/declaration-rule.mjs, validSignaturesSql and signatureUnits' reached)
 */
export async function declarationThresholds(db) {
  const out = {};
  for (const g of (await db.query('SELECT id FROM registration_groups')).rows) { const n = await groupThreshold(db, g.id); if (n > 0) out[g.id] = n; }
  const general = await thresholdCount(db);
  if (general > 0) out[''] = general;
  return out;
}

/** כמה נוכחים נרשמו בסדר מקבוצה אחת (או מכל הקבוצות) */
async function groupMarks(db, sederId, date, groupId) {
  return (await db.query(`SELECT count(*)::int AS n FROM attendance_marks m JOIN students s ON s.id = m.student_id
    WHERE m.seder_id = $1 AND m.on_date = $2 AND m.status IN ('present','late') AND ($3::text IS NULL AND ${testFree('s')} OR s.group_id = $3)`, [sederId, date, groupId ?? null])).rows[0].n;
}

/** מה שמסך הרישום צריך: ההגדרה, והחתימות של אתמול והיום */
export async function declarationsForRoster(db, today, me = null) {
  const mineOnly = narrow(me);
  const setting = await declarationSetting(db);
  const rows = (await db.query(`SELECT seder_id, on_date::text AS d, registrar, signed_at, user_id, device_id, group_id FROM seder_declarations WHERE on_date >= $1 ORDER BY signed_at`, [addDays(today, -1)])).rows;
  const groups = (await db.query('SELECT id, declaration_required FROM registration_groups ORDER BY sort_order')).rows;
  const thresholds = {};
  const required = {};   // לכל קבוצה: האם נדרשת הצהרה (המשגיח יכול לקבוע לקבוצה שלו אחרת מההגדרה הכללית)
  for (const g of groups) {
    if (mineOnly && !groupInScope(me, g.id)) continue;   // רושם: רק הקבוצות שלו
    thresholds[g.id] = await groupThreshold(db, g.id); required[g.id] = g.declaration_required ?? (setting.mode === 'required');
  }
  // round 23: where the user himself marked yesterday and today (`${date}|${sederId}|${groupId}`, from any device): the register screen
  // asks him to sign only a seder and group he marked in (src/declaration-rule.mjs). Marks still waiting on the device add to it there.
  const myMarked = me?.id ? (await db.query(`SELECT DISTINCT e.on_date::text AS d, e.seder_id, s.group_id FROM attendance_events e JOIN students s ON s.id = e.student_id
    WHERE e.user_id = $1 AND e.on_date >= $2 AND ${registeredSql('e')} AND s.group_id IS NOT NULL`, [me.id, addDays(today, -1)])).rows.map(r => `${r.d}|${r.seder_id}|${r.group_id}`) : [];
  return {
    declaration: { mode: setting.mode, text: setting.text, names: setting.nameEditable ? setting.names : [], nameEditable: setting.nameEditable, threshold: await thresholdCount(db), thresholds, required, backDays: setting.backDays },
    // רושם: רק ההצהרות שלו (המסך צריך אותן כדי לדעת שכבר חתם), ובלי מזהה המכשיר
    declarations: rows.filter(r => !mineOnly || r.user_id === me.id).map(r => ({ sederId: r.seder_id, date: r.d, registrar: r.registrar, signedAt: r.signed_at, userId: r.user_id, deviceId: mineOnly ? null : r.device_id, groupId: r.group_id ?? null })),
    myMarked,
  };
}

/**
 * Round 23: the internal assistant's tools for the registrars' count, the signatures and a registrar's own count: the same routes,
 * with the same permissions, as the screens and MCP (registrars_stats, signatures_list, my_registrations in src/mcp.mjs and
 * src/android-tools.mjs). The staff channel of the bot offers the first two (src/staff-tools/attendance.mjs, topic "students").
 */
export function declarationAiTools({ me, routes }) {
  if (!me || !routes?.['GET /api/registrars/stats']) return [];
  const call = (key, query) => routes[key]({ me, url: new URL(`http://local${key.split(' ')[1]}?${new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''))}`), body: {}, req: { headers: {} }, res: null, ip: 'ai' });
  const range = { from: { type: 'string', description: 'מתאריך (YYYY-MM-DD)' }, to: { type: 'string', description: 'עד תאריך (YYYY-MM-DD)' } };
  const tools = [];
  if (can(me, 'declaration.manage')) tools.push({
    name: 'registrars_stats', label: () => 'בודק את ספירת הרישומים של הרושמים',
    description: 'לכל רושם בטווח תאריכים (עד 100 יום, בדרך כלל חודש עברי): כמה סדרים ורישומים נספרו, מה לא נספר כי אין חתימה ואין אישור בדיעבד, השכר לפי התעריף, והפירוט לכל סדר וקבוצה (credited: הסדר נספר לו; creditTo: למי נספר הסדר כשלא לו). סדר וקבוצה נספרים פעם אחת. רישומים של צוות מוצגים בנפרד (staff).',
    input_schema: { type: 'object', properties: range, required: ['from', 'to'] },
    run: input => call('GET /api/registrars/stats', { from: input.from, to: input.to }),
  }, {
    name: 'signatures_list', label: () => 'בודק את חתימות הרושמים',
    description: 'חתימות "סיימתי לרשום" (valid: false = חתימה שלא נספרת), אישורים בדיעבד, ו־missing: סדרים וקבוצות שממתינים לאישור בדיעבד (שורה אחת לכל סדר וקבוצה), ליום אחד (date) או לטווח (from + to, עד שלוש שנים).',
    input_schema: { type: 'object', properties: { date: { type: 'string', description: 'יום אחד (YYYY-MM-DD)' }, ...range } },
    run: async input => {
      const r = await call('GET /api/declarations', input.from ? { from: input.from, to: input.to ?? input.from } : { date: input.date });
      // the signature images stay on the screen (they are large and say nothing to a model)
      return { ...r, declarations: r.declarations.map(({ signature: _s, statement: _t, ...d }) => d) };
    },
  });
  if (can(me, 'attendance.mark')) tools.push({
    name: 'my_registrations', label: () => 'בודק את הרישומים והשכר שלך',
    description: 'הרישומים של המשתמש בטווח תאריכים (from, to; בדרך כלל חודש עברי, עד 100 יום): כמה סדרים ורישומים נספרו, השכר לפי התעריף (רק אם נקבע), וסדרים שממתינים לאישור בדיעבד.',
    input_schema: { type: 'object', properties: range, required: ['from', 'to'] },
    run: input => call('GET /api/registrars/mine', { from: input.from, to: input.to }),
  });
  return tools;
}

export function declarationRoutes({ db, now = () => new Date() }) {
  /**
   * Round 23: the facts of a range for the signature rule (src/declaration-rule.mjs, signatureUnits): who marked how many in every
   * seder, date and group (from any device and sign-in), the signatures in signing order, the approvals afterwards, and whether a
   * signature is required (the same rule as the attendance engine). Every count below reads them: the registrars' count, a
   * registrar's own count, the signatures and what waits for an approval afterwards.
   */
  async function signatureFacts(from, to) {
    const setting = await declarationSetting(db);
    const groupRows = (await db.query('SELECT id, name, declaration_required, is_test FROM registration_groups')).rows;
    const groupRequired = new Map(groupRows.filter(g => g.declaration_required != null).map(g => [g.id, g.declaration_required]));
    const [marks, signatures, waivers, sedarim, totals, thresholds] = await Promise.all([
      db.query(`SELECT e.user_id, u.display_name AS user_name, u.role, e.seder_id, e.on_date::text AS d, st.group_id AS g, count(DISTINCT e.student_id)::int AS n, min(e.marked_at) AS first
        FROM attendance_events e LEFT JOIN users u ON u.id = e.user_id JOIN students st ON st.id = e.student_id
        WHERE e.on_date BETWEEN $1 AND $2 AND ${registeredSql('e')}
        GROUP BY e.user_id, u.display_name, u.role, e.seder_id, e.on_date, st.group_id`, [from, to]),
      db.query('SELECT id, seder_id, on_date::text AS d, registrar, user_id, group_id, note, threshold_pending FROM seder_declarations WHERE on_date BETWEEN $1 AND $2 ORDER BY signed_at, id', [from, to]),
      db.query('SELECT seder_id, on_date::text AS d, group_id FROM declaration_waivers WHERE on_date BETWEEN $1 AND $2', [from, to]),
      db.query('SELECT id, name, sort_order FROM sedarim'),
      // the group's marks (present / late, by anyone) in every seder and day ('' = students without a group): a declaration that
      // arrived below the threshold holds only where they reach it now
      db.query(`SELECT m.seder_id, m.on_date::text AS d, COALESCE(s.group_id, '') AS g, count(*)::int AS n FROM attendance_marks m JOIN students s ON s.id = m.student_id
        WHERE m.on_date BETWEEN $1 AND $2 AND m.status IN ('present','late') GROUP BY m.seder_id, m.on_date, COALESCE(s.group_id, '')`, [from, to]),
      declarationThresholds(db),
    ]);
    const total = new Map(totals.rows.map(r => [`${r.d}|${r.seder_id}|${r.g}`, r.n]));
    const rule = signatureUnits({
      reached: (date, sederId, groupId) => (total.get(`${date}|${sederId}|${groupId ?? ''}`) ?? 0) >= (thresholds[groupId ?? ''] ?? 0),
      marks: marks.rows.map(m => ({ userId: m.user_id, role: m.role, sederId: m.seder_id, date: m.d, groupId: m.g, n: m.n, first: m.first })),
      signatures: signatures.rows.map(s => ({ userId: s.user_id, sederId: s.seder_id, date: s.d, groupId: s.group_id, pending: s.threshold_pending === true })),
      waivers: waivers.rows.map(w => ({ sederId: w.seder_id, date: w.d, groupId: w.group_id })),
      required: (date, groupId) => requiredFor(setting, groupRequired, date, groupId),
    });
    const users = new Map(marks.rows.map(m => [m.user_id, { name: m.user_name, role: m.role }]));
    // the name a registrar signed with in a seder (any group; the last one), else his account's name; and the note he wrote
    const signedName = new Map(), notes = new Map();
    for (const s of signatures.rows) { const k = `${s.user_id}|${s.seder_id}|${s.d}`; signedName.set(k, s.registrar); if (s.note) notes.set(k, s.note); }
    const nameOf = (userId, sederId, date) => signedName.get(`${userId}|${sederId}|${date}`) ?? users.get(userId)?.name ?? 'משתמש לא ידוע';
    const groupName = new Map(groupRows.map(g => [g.id, g.name]));
    const testGroups = new Set(groupRows.filter(g => g.is_test).map(g => g.id));
    const sederOf = new Map(sedarim.rows.map(s => [s.id, s]));
    return {
      setting, rule, users, nameOf, notes, sederOf, groupName,
      /** the signature rows in signing order, each with whether it holds */
      signatures: signatures.rows.map((s, i) => ({ ...s, holds: rule.holds(i) })),
      /** the units of real groups (a test group's marks are never counted, src/test-groups.mjs) */
      units: () => [...rule.units.values()].filter(u => !testGroups.has(u.groupId)),
      /** one group of a user's seder, as the details show it */
      line(u, userId) {
        return { groupId: u.groupId, group: groupName.get(u.groupId) ?? null, marks: u.users.get(userId)?.n ?? 0, required: u.required, declared: u.declared, signed: u.signers.includes(userId),
          waived: u.waived, counted: u.counted, credited: u.creditTo === userId, creditTo: u.creditTo && u.creditTo !== userId ? nameOf(u.creditTo, u.sederId, u.date) : null };
      },
    };
  }

  /** a row of the details (one user, one seder, one day; every device and sign-in together): the groups, what counted and what did not */
  const rowOf = ({ groups, ...rest }) => {
    const countedMarks = groups.filter(g => g.counted).reduce((n, g) => n + g.marks, 0);
    const uncountedMarks = groups.filter(g => !g.counted).reduce((n, g) => n + g.marks, 0);
    return { ...rest, marks: countedMarks + uncountedMarks, countedMarks, uncountedMarks, counted: uncountedMarks === 0, partly: countedMarks > 0 && uncountedMarks > 0,
      waived: groups.some(g => g.waived), signed: groups.some(g => g.signed), credited: groups.some(g => g.credited),
      groups: groups.sort((a, b) => String(a.group ?? '').localeCompare(String(b.group ?? ''))) };
  };
  /** the rows of one user (or every user) of a range, keyed by user, seder and day */
  const rowsOf = (f, keep = () => true) => {
    const rows = new Map();
    for (const u of f.units()) for (const x of u.users.values()) {
      if (!keep(x)) continue;
      const k = `${x.userId}|${u.sederId}|${u.date}`;
      if (!rows.has(k)) rows.set(k, { userId: x.userId, role: x.role, date: u.date, sederId: u.sederId, groups: [] });
      rows.get(k).groups.push(f.line(u, x.userId));
    }
    return [...rows.values()];
  };

  return {
    'GET /api/declaration/settings': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const s = await declarationSetting(db);
      const groups = (await db.query('SELECT id, name, declaration_threshold FROM registration_groups ORDER BY sort_order')).rows;
      return { ...s, threshold: await thresholdCount(db), canManage: can(me, 'declaration.manage'), canGlobal: can(me, 'settings.manage'),
        groups: await Promise.all(groups.filter(g => !narrow(me) || groupInScope(me, g.id)).map(async g => ({ id: g.id, name: g.name, declarationThreshold: g.declaration_threshold == null ? null : Number(g.declaration_threshold), effective: await groupThreshold(db, g.id) }))) };
    },

    'POST /api/declaration/settings': async ({ me, body }) => {
      need(me, 'declaration.manage');
      const cur = await declarationSetting(db);
      const mode = ['required', 'optional', 'off'].includes(body.mode) ? body.mode : cur.mode;
      const text = String(body.text ?? cur.text).trim().slice(0, 1200);
      if (text.length < 20) throw fail(400, 'נוסח ההצהרה קצר מדי');
      const names = [...new Set((Array.isArray(body.names) ? body.names : cur.names).map(cleanName).filter(n => n.length >= 2))].slice(0, 60);
      let from = body.from === null || body.from === '' ? null : body.from === undefined ? cur.from : String(body.from);
      if (from && !validDate(from)) throw fail(400, 'תאריך לא תקין');
      const backDays = body.backDays === undefined ? cur.backDays : Number(body.backDays);
      if (!Number.isInteger(backDays) || backDays < 0 || backDays > 7) throw fail(400, 'מספר הימים להשלמת הצהרה צריך להיות בין 0 ל־7');
      const nameEditable = typeof body.nameEditable === 'boolean' ? body.nameEditable : cur.nameEditable;
      const next = { mode, text, names, from, backDays, nameEditable };
      // round 22 (test report, finding 3): what applies to the whole yeshiva (the requirement, the text, the names, the start date,
      // the days back) is for a manager or the admin (settings.manage); a mashgiach sets only the threshold of his own groups.
      const was = { mode: cur.mode, text: cur.text, names: cur.names, from: cur.from, backDays: cur.backDays, nameEditable: cur.nameEditable };
      if (JSON.stringify(was) !== JSON.stringify(next) && !can(me, 'settings.manage')) throw fail(403, 'את ההגדרות הכלליות של ההצהרה משנים מנהל או אדמין. משגיח קובע את סף ההצהרה של הקבוצות שלו.');
      const thresholds = body.groupThresholds && typeof body.groupThresholds === 'object' ? Object.entries(body.groupThresholds) : [];
      for (const [groupId] of thresholds) if (!can(me, 'settings.manage') && !groupInScope(me, groupId)) throw fail(403, 'אפשר לקבוע סף רק לקבוצות שלך');
      await db.tx(async q => {
        await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['declaration', JSON.stringify(next)]);
        // סף ההצהרה לכל קבוצה: מספר, או ריק = כמו הסף של "התקיים רישום"
        if (thresholds.length) {
          for (const [groupId, v] of thresholds) {
            const n = v === null || v === '' ? null : Number(v);
            if (n !== null && (!Number.isInteger(n) || n < 0 || n > 1000)) throw fail(400, 'סף ההצהרה צריך להיות מספר שלם');
            await q.query('UPDATE registration_groups SET declaration_threshold = $2 WHERE id = $1', [groupId, n]);
          }
        }
        await audit(q, { userId: me.id, action: 'settings.declaration', entity: 'settings', before: { mode: cur.mode, from: cur.from }, after: { mode, from, names: names.length } });
      });
      return { ok: true, ...next };
    },

    /** מצב הסדר מבחינת הרושם: מי כבר חתם, כמה רשם הרושם הזה, ומה הסף */
    'GET /api/declaration/state': async ({ me, url }) => {
      need(me, 'attendance.mark');
      const deviceId = me.session?.device_id ?? null;
      const sederId = url.searchParams.get('seder');
      const date = url.searchParams.get('date');
      if (!sederId || !validDate(date)) throw fail(400, 'סדר או תאריך לא תקינים');
      const [signed, mineByGroup, groups] = await Promise.all([
        db.query(`SELECT d.registrar, d.signed_at, d.user_id, d.device_id, d.marks_count, d.group_id, g.name AS group_name FROM seder_declarations d LEFT JOIN registration_groups g ON g.id = d.group_id
          WHERE d.seder_id = $1 AND d.on_date = $2 ORDER BY d.signed_at`, [sederId, date]),
        db.query(`SELECT s.group_id, count(DISTINCT e.student_id)::int AS n FROM attendance_events e JOIN students s ON s.id = e.student_id
          WHERE e.seder_id = $1 AND e.on_date = $2 AND e.outcome = 'applied' AND e.status IN ('present','late') AND e.user_id = $3 GROUP BY s.group_id`, [sederId, date, me.id]),
        db.query('SELECT id, name, is_test FROM registration_groups ORDER BY sort_order'),
      ]);
      const mine = new Map(mineByGroup.rows.map(r => [r.group_id, r.n]));
      // round 22: a test group shows its own marks (as its declaration saves them); the total of all groups leaves it out, as POST does
      const testIds = new Set(groups.rows.filter(g => g.is_test).map(g => g.id));
      // הקבוצות שהרושם רשאי להצהיר עליהן (הקבוצות שבהיקף שלו), עם כמה רשם בכל אחת, הסף, וכמה נרשמו בה בסך הכל
      const allowed = groups.rows.filter(g => canAccessStudent(me, { id: '', groupId: g.id, classIds: [] }));
      const perGroup = await Promise.all(allowed.map(async g => ({ id: g.id, name: g.name, myMarks: mine.get(g.id) ?? 0, totalMarks: await groupMarks(db, sederId, date, g.id), threshold: await groupThreshold(db, g.id) })));
      const best = [...perGroup].sort((a, b) => b.myMarks - a.myMarks)[0];
      // רושם רואה מי חתם רק בקבוצות שלו (ואת החתימות של עצמו), והסך הכולל הוא של הקבוצות שלו בלבד
      const mineOnly = narrow(me);
      const mayKnow = r => !mineOnly || r.user_id === me.id || (r.group_id != null && allowed.some(g => g.id === r.group_id));
      return { signed: signed.rows.filter(mayKnow).map(r => ({ registrar: r.registrar, signedAt: r.signed_at, mine: r.user_id === me.id && (!deviceId || !r.device_id || r.device_id === deviceId), marks: r.marks_count, groupId: r.group_id ?? null, group: r.group_name ?? null })),
        groups: perGroup, defaultGroup: best?.myMarks ? best.id : (perGroup[0]?.id ?? null),
        myMarks: [...mine].filter(([g]) => !testIds.has(g)).reduce((a, [, n]) => a + n, 0), totalMarks: mineOnly ? perGroup.filter(g => !testIds.has(g.id)).reduce((a, g) => a + g.totalMarks, 0) : await groupMarks(db, sederId, date, null), threshold: await thresholdCount(db) };
    },

    'POST /api/declaration': async ({ me, body }) => {
      need(me, 'attendance.mark');
      const deviceId = me.session?.device_id ?? null;
      const setting = await declarationSetting(db);
      if (setting.mode === 'off') throw fail(400, 'הצהרת הרושם כבויה בהגדרות');
      const sederId = String(body.sederId ?? '');
      const date = String(body.date ?? '');
      if (!validDate(date)) throw fail(400, 'תאריך לא תקין');
      const today = localDate(now());
      if (date > today || date < addDays(today, -setting.backDays)) throw fail(400, setting.backDays ? `אפשר להשלים הצהרה רק על סדר מ־${setting.backDays} הימים האחרונים` : 'אפשר להשלים הצהרה רק על סדר של היום. על סדר מיום קודם, משגיח או מנהל יכולים לאשר את הרישום בדיעבד.');
      const seder = (await db.query('SELECT id, name FROM sedarim WHERE id = $1', [sederId])).rows[0];
      if (!seder) throw fail(400, 'סדר לא תקין');
      // the name in the declaration: the account's own name, unless the manager allowed registrars to change it
      const registrar = setting.nameEditable ? cleanName(body.registrar) : cleanName(me.name);
      if (registrar.length < 2) throw fail(400, 'צריך לבחור או להקליד את שם הרושם');
      // רושם לא חותם בשם של משתמש אחר (לכל רושם חשבון משלו, והספירה לשכר היא לפי השם שבהצהרה)
      if (narrow(me)) {
        const other = (await db.query(`SELECT 1 FROM users WHERE deleted_at IS NULL AND id <> $1 AND lower(regexp_replace(btrim(display_name), '[[:space:]]+', ' ', 'g')) = lower($2) LIMIT 1`, [me.id, registrar])).rows[0];
        if (other) throw fail(403, 'אי אפשר לחתום בשם של משתמש אחר. חותמים בשם שלך.');
      }
      const signature = String(body.signature ?? '');
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length < 600) throw fail(400, 'חסרה חתימה');
      if (signature.length > 120_000) throw fail(413, 'החתימה גדולה מדי');
      const clientKey = typeof body.clientKey === 'string' && body.clientKey.length >= 8 ? body.clientKey.slice(0, 80) : null;
      if (clientKey) {
        const dup = (await db.query('SELECT id FROM seder_declarations WHERE client_key = $1', [clientKey])).rows[0];
        if (dup) return { ok: true, id: Number(dup.id), repeated: true };
      }
      // קבוצת הרישום שההצהרה חלה עליה. רושם מצהיר רק על קבוצה שבהיקף שלו (האדמין יכול להרחיב את ההיקף).
      const groupId = body.groupId ? String(body.groupId) : null;
      const group = groupId ? (await db.query('SELECT id, name FROM registration_groups WHERE id = $1', [groupId])).rows[0] : null;
      if (groupId && !group) throw fail(400, 'קבוצת רישום לא תקינה');
      if (group && !canAccessStudent(me, { id: '', groupId, classIds: [] })) throw fail(403, 'אפשר להצהיר רק על קבוצת רישום שאתה רושם בה');
      // round 23: queued = signed on the device while some of its marks were still on their way (offline, or online with marks still
      // waiting in the device's queue). Such a declaration is always kept: the device checked the threshold and the user's own marks
      // when it was signed, and refusing it here would make the device drop it (docs/decisions.md, bug 3 of the offline
      // declaration). It counts only once the signer's own marks in that seder and group are on the server; one that arrived below
      // the threshold is kept as threshold_pending (migration 060) and holds only once the group's marks reach it (src/declaration-rule.mjs,
      // checked wherever anything is counted): until then it waits for an approval afterwards. Every other declaration passed the
      // check here and holds as before, whatever the threshold or the group's size later.
      const queued = body.queued === true;
      // אפשר להצהיר רק אחרי שהרישום בקבוצה הגיע לסף שלה (אם יש סף)
      const threshold = group ? await groupThreshold(db, groupId) : await thresholdCount(db);
      const total = await groupMarks(db, sederId, date, groupId);
      const pending = !!threshold && total < threshold;
      if (!queued && pending) throw fail(409, `אפשר להצהיר רק אחרי שנרשמו לפחות ${threshold} תלמידים${group ? ` ב${group.name}` : ''} בסדר. עד עכשיו נרשמו ${total}.`);
      const mine = (await db.query(`SELECT count(DISTINCT e.student_id)::int AS n FROM attendance_events e JOIN students s ON s.id = e.student_id
        WHERE e.seder_id = $1 AND e.on_date = $2 AND ${registeredSql('e')} AND e.user_id = $3 AND ($4::text IS NULL AND ${testFree('s')} OR s.group_id = $4)`, [sederId, date, me.id, groupId])).rows[0].n;
      // only who marked in that seder and group signs for it; a direct call (not from a device) without such marks is refused
      if (!mine && !queued) throw fail(409, `אין רישומים שלך${group ? ` ב${group.name}` : ''} בסדר הזה.`);
      const id = await db.tx(async q => {
        const note = typeof body.note === 'string' && body.note.trim() ? body.note.replace(/\s+/g, ' ').trim().slice(0, 400) : null;
        const row = (await q.query(`INSERT INTO seder_declarations (seder_id, on_date, registrar, statement, signature, user_id, device_id, marks_count, client_key, group_id, note, threshold_pending)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [sederId, date, registrar, setting.text, signature, me.id, deviceId ?? null, mine, clientKey, groupId, note, pending])).rows[0];
        // שם שהוקלד ידנית נשמר ברשימה לפעם הבאה
        if (setting.nameEditable && !setting.names.includes(registrar)) {
          const next = { mode: setting.mode, text: setting.text, from: setting.from, backDays: setting.backDays, nameEditable: setting.nameEditable, names: [...setting.names, registrar].slice(-60) };
          await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['declaration', JSON.stringify(next)]);
        }
        await audit(q, { userId: me.id, deviceId: deviceId ?? null, action: 'declaration.sign', entity: 'seder', entityId: sederId, after: { date, registrar, marks: mine, seder: seder.name, group: group?.name ?? null } });
        return Number(row.id);
      });
      return { ok: true, id, marks: mine };
    },

    /** החתימות של יום אחד (לבדיקה של משגיח או מנהל), כולל תמונת החתימה */
    'GET /api/declarations': async ({ me, url }) => {
      need(me, 'declaration.manage');
      // יום אחד (date), או טווח (from + to, עד 186 יום) כדי לראות הכל יחד
      const range = validDate(url.searchParams.get('from')) && validDate(url.searchParams.get('to'));
      const date = range ? url.searchParams.get('from') : url.searchParams.get('date');
      const until = range ? url.searchParams.get('to') : date;
      if (!validDate(date) || until < date) throw fail(400, 'תאריך לא תקין');
      if (range && (Date.parse(until) - Date.parse(date)) / 86_400_000 > 1100) throw fail(400, 'אפשר להציג עד שלוש שנים בבת אחת');
      const rows = (await db.query(`SELECT d.id, d.on_date::text AS d, d.seder_id, s.name AS seder, d.registrar, d.statement, ${range ? 'NULL AS signature' : 'd.signature'}, d.signed_at, d.marks_count, u.display_name AS user_name, v.label AS device, d.group_id, g.name AS group_name, d.note
        FROM seder_declarations d JOIN sedarim s ON s.id = d.seder_id LEFT JOIN users u ON u.id = d.user_id LEFT JOIN devices v ON v.id = d.device_id LEFT JOIN registration_groups g ON g.id = d.group_id
        WHERE d.on_date BETWEEN $1 AND $2 ORDER BY d.on_date DESC, s.sort_order, d.signed_at`, [date, until])).rows;
      const waivers = (await db.query(`SELECT w.on_date::text AS d, w.seder_id, s.name AS seder, w.group_id, g.name AS group_name, w.approved_at, w.note, u.display_name AS by_name FROM declaration_waivers w
        JOIN sedarim s ON s.id = w.seder_id LEFT JOIN registration_groups g ON g.id = w.group_id LEFT JOIN users u ON u.id = w.approved_by WHERE w.on_date BETWEEN $1 AND $2 ORDER BY w.on_date DESC, s.sort_order`, [date, until])).rows;
      // round 23: waiting for an approval afterwards = one row per seder and group that a registrar marked in, where a signature is
      // required and no signature holds and nobody approved it (src/declaration-rule.mjs); never a row per registrar or per device
      const f = await signatureFacts(date, until);
      const holds = new Set(f.signatures.filter(s => s.holds).map(s => Number(s.id)));
      const waiting = f.units().filter(u => u.required && !u.covered && [...u.users.values()].some(x => isRegistrarRole(x.role)));
      const together = waiting.length ? new Map((await db.query(`SELECT e.on_date::text AS d, e.seder_id, st.group_id AS g, count(DISTINCT e.student_id)::int AS n
        FROM attendance_events e LEFT JOIN users u ON u.id = e.user_id JOIN students st ON st.id = e.student_id
        WHERE e.on_date BETWEEN $1 AND $2 AND ${registeredSql('e')} AND (u.role IS NULL OR u.role = 'registrar') GROUP BY e.on_date, e.seder_id, st.group_id`, [date, until])).rows.map(r => [`${r.d}|${r.seder_id}|${r.g ?? ''}`, r.n])) : new Map();
      const missing = waiting.map(u => {
        const registrars = [...u.users.values()].filter(x => isRegistrarRole(x.role));
        return { date: u.date, dateHebrew: hebrewDate(u.date), sederId: u.sederId, seder: f.sederOf.get(u.sederId)?.name ?? u.sederId, groupId: u.groupId, group: f.groupName.get(u.groupId) ?? null,
          marks: together.get(u.key) ?? Math.max(...registrars.map(x => x.n)), users: [...new Set(registrars.map(x => f.users.get(x.userId)?.name ?? 'משתמש לא ידוע'))].sort().join(', '), order: f.sederOf.get(u.sederId)?.sort_order ?? 0 };
      }).sort((a, b) => b.date.localeCompare(a.date) || a.order - b.order || String(a.group ?? '').localeCompare(String(b.group ?? ''))).map(({ order: _o, ...m }) => m);
      return { date, to: until, range, dateHebrew: hebrewDate(date), declarations: rows.map(r => ({ id: Number(r.id), date: r.d, dateHebrew: hebrewDate(r.d), sederId: r.seder_id, seder: r.seder, registrar: r.registrar, statement: r.statement, signature: r.signature,
          signedAt: r.signed_at, marks: r.marks_count, user: r.user_name, device: r.device, groupId: r.group_id ?? null, group: r.group_name ?? (r.group_id ? r.group_id : 'כל הקבוצות'), note: r.note ?? null,
          valid: holds.has(Number(r.id)) })),
        waivers: waivers.map(w => ({ date: w.d, dateHebrew: hebrewDate(w.d), sederId: w.seder_id, seder: w.seder, groupId: w.group_id, group: w.group_id === '*' ? 'כל הקבוצות' : w.group_name, at: w.approved_at, note: w.note, by: w.by_name })),
        missing };
    },

    /** החתימה עצמה של הצהרה אחת (במסך "הכל" החתימות לא נטענות מראש, כדי שהתקופה הארוכה תיטען מהר) */
    'GET /api/declarations/signature': async ({ me, url }) => {
      need(me, 'declaration.manage');
      const id = Number(url.searchParams.get('id'));
      if (!Number.isInteger(id) || id <= 0) throw fail(400, 'מזהה לא תקין');
      const row = (await db.query('SELECT signature, registrar, statement FROM seder_declarations WHERE id = $1', [id])).rows[0];
      if (!row) throw fail(404, 'ההצהרה לא נמצאה');
      return { signature: row.signature, registrar: row.registrar, statement: row.statement };
    },
    /** אישור בדיעבד של רישום בלי הצהרה (אדמין, מנהל, משגיח): הסדר נספר כאילו הייתה הצהרה. ביטול: undo=true */
    'POST /api/declaration/waive': async ({ me, body }) => {
      need(me, 'declaration.manage');
      const sederId = String(body.sederId ?? '');
      const date = String(body.date ?? '');
      const groupId = String(body.groupId ?? '*');
      if (!validDate(date)) throw fail(400, 'תאריך לא תקין');
      if (!(await db.query('SELECT 1 FROM sedarim WHERE id = $1', [sederId])).rows.length) throw fail(400, 'סדר לא תקין');
      if (groupId !== '*' && !(await db.query('SELECT 1 FROM registration_groups WHERE id = $1', [groupId])).rows.length) throw fail(400, 'קבוצת רישום לא תקינה');
      // round 22 (test report, finding 3): a mashgiach approves only his own groups; "all groups" is for whoever sees all of them
      if (!can(me, 'settings.manage')) {
        if (groupId === '*' ? !(me.scopeAll ?? !SCOPED_ROLES.has(me.role)) : !groupInScope(me, groupId)) throw fail(403, groupId === '*' ? 'אישור לכל הקבוצות שמור למי שרואה את כל הקבוצות. אפשר לאשר כל קבוצה שלך בנפרד.' : 'אפשר לאשר בדיעבד רק בקבוצות שלך');
      }
      await db.tx(async q => {
        if (body.undo) await q.query('DELETE FROM declaration_waivers WHERE seder_id = $1 AND on_date = $2 AND group_id = $3', [sederId, date, groupId]);
        else await q.query(`INSERT INTO declaration_waivers (seder_id, on_date, group_id, approved_by, note) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (seder_id, on_date, group_id) DO UPDATE SET approved_by = EXCLUDED.approved_by, approved_at = now(), note = EXCLUDED.note`, [sederId, date, groupId, me.id, String(body.note ?? '').trim().slice(0, 300) || null]);
        await audit(q, { userId: me.id, action: body.undo ? 'declaration.unwaive' : 'declaration.waive', entity: 'seder', entityId: sederId, after: { date, groupId } });
      });
      return { ok: true };
    },

    /**
     * כמה רשם כל רושם בטווח תאריכים (בדרך כלל חודש עברי), לחישוב השכר.
     * רישום = תלמיד שסומן נוכח או איחור על ידי הרושם, פעם אחת לכל סדר. השם: לפי החתימה של אותו רושם באותו סדר; בלי חתימה, שם המשתמש.
     * כשההצהרה נדרשת, רישום בסדר וקבוצה שאין עליהם חתימה ואין אישור בדיעבד מוצג בנפרד ואינו נכלל בסך הכל.
     * round 23 (src/declaration-rule.mjs): one row per registrar, seder and day from every device and sign-in; a seder and group
     * counts once, for one registrar (sedarim, and the pay per seder); with pay per mark every registrar gets his own marks.
     */
    'GET /api/registrars/stats': async ({ me, url }) => {
      need(me, 'declaration.manage');
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!validDate(from) || !validDate(to) || from > to) throw fail(400, 'טווח תאריכים לא תקין');
      if (addDays(from, 100) < to) throw fail(400, 'הטווח ארוך מדי (עד 100 יום)');
      const f = await signatureFacts(from, to);
      const people = new Map();
      const person = name => { if (!people.has(name)) people.set(name, { name, sedarim: 0, marks: 0, unsignedSedarim: 0, unsignedMarks: 0, rows: [] }); return people.get(name); };
      // רישומים של צוות (אדמין, מנהל, משגיח): לא דורשים הצהרה ולא נכנסים לשכר הרושמים. מוצגים בנפרד, בלי "לא נספר".
      const staff = new Map();
      for (const r of rowsOf(f)) {
        const marks = r.groups.reduce((n, g) => n + g.marks, 0);
        if (!isRegistrarRole(r.role)) {
          const st = staff.get(r.userId) ?? { name: f.users.get(r.userId)?.name ?? 'משתמש', sedarim: 0, marks: 0 };
          st.sedarim += 1; st.marks += marks; staff.set(r.userId, st);
          continue;
        }
        const k = `${r.userId}|${r.sederId}|${r.date}`;
        const p = person(f.nameOf(r.userId, r.sederId, r.date));
        const row = rowOf({ date: r.date, seder: f.sederOf.get(r.sederId)?.name ?? r.sederId, sederId: r.sederId, groups: r.groups, account: f.users.get(r.userId)?.name ?? null, note: f.notes.get(k) ?? null });
        if (row.credited) p.sedarim += 1;
        p.marks += row.countedMarks;
        if (row.uncountedMarks) { if (!row.countedMarks) p.unsignedSedarim += 1; p.unsignedMarks += row.uncountedMarks; }
        p.rows.push(row);
      }
      const list = [...people.values()].map(p => ({ ...p, rows: p.rows.sort((a, b) => a.date.localeCompare(b.date) || a.seder.localeCompare(b.seder)) })).sort((a, b) => b.marks - a.marks || a.name.localeCompare(b.name));
      const pay = await getSetting(db, 'registrar_pay', { unit: 'seder', rate: 0, currency: '$' });
      const payOf = p => (Number(pay.rate) > 0 ? Math.round((pay.unit === 'mark' ? p.marks : p.sedarim) * Number(pay.rate) * 100) / 100 : null);
      // what waits for an approval afterwards: each seder and group once, however many registrars marked in it
      const open = f.units().filter(u => !u.counted && [...u.users.values()].some(x => isRegistrarRole(x.role)));
      return { from, to, mode: f.setting.mode, requiredFrom: f.setting.from, pay, canApprove: can(me, 'declaration.manage'), registrars: list.map(p => ({ ...p, pay: payOf(p) })),
        staff: [...staff.values()].sort((a, b) => b.marks - a.marks),
        total: { sedarim: list.reduce((n, p) => n + p.sedarim, 0), marks: list.reduce((n, p) => n + p.marks, 0), unsignedMarks: list.reduce((n, p) => n + p.unsignedMarks, 0),
          unsignedSedarim: open.length, pay: Number(pay.rate) > 0 ? Math.round(list.reduce((n, p) => n + (payOf(p) ?? 0), 0) * 100) / 100 : null } };
    },
    /**
     * Round 16 (the user): a registrar sees his own registrations and his pay for a range (the screen asks for one Hebrew month):
     * the same counting as /api/registrars/stats, for the signed-in user's own marks only. A seder without a declaration (when it
     * is required) is listed apart, so he can ask the mashgiach to approve it. The pay appears only once a rate was set.
     */
    'GET /api/registrars/mine': async ({ me, url }) => {
      need(me, 'attendance.mark');
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (!validDate(from) || !validDate(to) || from > to) throw fail(400, 'טווח תאריכים לא תקין');
      if (addDays(from, 100) < to) throw fail(400, 'הטווח ארוך מדי (עד 100 יום)');
      const f = await signatureFacts(from, to);
      // only a plain registrar's marks need a declaration (staff marks never do, as in the stats); round 23: one row per seder and
      // day from every device, and the seder counts for him only when it is his (src/declaration-rule.mjs). Who else it counted for
      // is not his to know (a registrar learns nothing about other registrars).
      const registrar = me.role === 'registrar';
      const rows = rowsOf(f, x => x.userId === me.id).map(r => {
        const row = rowOf({ date: r.date, seder: f.sederOf.get(r.sederId)?.name ?? r.sederId, sederId: r.sederId,
          groups: r.groups.map(g => (registrar ? g : { ...g, required: false, counted: true, credited: true })) });
        return { date: row.date, seder: row.seder, marks: row.marks, signed: row.signed, waived: row.waived, counted: row.counted, partly: row.partly, countedMarks: row.countedMarks, uncountedMarks: row.uncountedMarks, credited: row.credited };
      }).sort((a, b) => a.date.localeCompare(b.date) || a.seder.localeCompare(b.seder));
      const counted = rows.filter(r => r.countedMarks), open = rows.filter(r => r.uncountedMarks);
      const pay = await getSetting(db, 'registrar_pay', { unit: 'seder', rate: 0, currency: '$' });
      const rate = Number(pay.rate) > 0 && registrar ? pay : null;
      const payOf = (n, marksN) => (rate ? Math.round((rate.unit === 'mark' ? marksN : n) * Number(rate.rate) * 100) / 100 : null);
      const countedMarks = counted.reduce((n, r) => n + r.countedMarks, 0), openMarks = open.reduce((n, r) => n + r.uncountedMarks, 0);
      const sedarim = rows.filter(r => r.credited).length;
      const openSedarim = rows.filter(r => r.uncountedMarks && !r.countedMarks).length;
      return { from, to, mode: f.setting.mode, pay: rate ? { unit: rate.unit, rate: Number(rate.rate), currency: rate.currency } : null,
        total: { sedarim, marks: countedMarks, pay: payOf(sedarim, countedMarks), unsignedSedarim: openSedarim, unsignedMarks: openMarks, unsignedPay: payOf(openSedarim, openMarks) }, rows };
    },

    /** התעריף לחישוב השכר של הרושמים: לכל סדר שנספר, או לכל רישום */
    'POST /api/registrars/pay': async ({ me, body }) => {
      need(me, 'settings.manage');                 // round 22 (test report, finding 3): the pay rate is for a manager or the admin
      const unit = body.unit === 'mark' ? 'mark' : 'seder';
      const rate = Math.max(0, Math.min(1000, Number(body.rate) || 0));
      const currency = ['$', '₪'].includes(body.currency) ? body.currency : '$';
      await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['registrar_pay', JSON.stringify({ unit, rate, currency })]);
      await audit(db, { userId: me.id, action: 'registrar_pay.set', entity: 'settings', entityId: 'registrar_pay' });
      return { ok: true, pay: { unit, rate, currency } };
    },
  };
}
