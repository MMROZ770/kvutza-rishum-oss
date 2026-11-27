// Round 22 (the user: "רישומים בלי הצהרה שאישרתי בדיעבד עדיין מוצגים במסך ספירת רישומים כאילו היו רישומים בלי הצהרה שלא נספרים"):
// one rule for "does a registrar's seder count", shared by the attendance engine (src/cache.mjs) and the registrars' count
// (GET /api/registrars/stats and /mine in src/declarations.mjs), so the count screen always agrees with the attendance table.
//
// - A declaration is required for a group on a date when the group says so (registration_groups.declaration_required true/false
//   beats the general setting; the requirement starts at the general start date, when one is set), or else when the general
//   setting is "required" from its start date. Without a start date the declarations are collected and nothing depends on them.
// - A seder of a group is declared when a signature holds for it (round 23, below: its signer marked in that group of that seder),
//   or when a mashgiach, a manager or the admin approved it afterwards (declaration_waivers, for the group or '*').

/** is a declaration required on this date by the general setting (declaration: { mode: 'required', from }) */
export const declarationRequired = (setting, date) => !!setting && setting.mode === 'required' && typeof setting.from === 'string' && date >= setting.from;

/**
 * is a declaration required for this group on this date
 * @param {{ mode?: string, from?: string|null }|null} setting  the general declaration setting
 * @param {Map<string, boolean>} groupRequired                     registration_groups.declaration_required that are not null
 */
export function requiredFor(setting, groupRequired, date, groupId) {
  if (groupRequired?.has(groupId)) return groupRequired.get(groupId) === true && (!setting?.from || date >= setting.from);
  return declarationRequired(setting, date);
}

/** the declared set holds `${sederId}|${groupId or '*'}` for one date */
export const isDeclared = (declared, sederId, groupId) => declared.has(`${sederId}|*`) || declared.has(`${sederId}|${groupId}`);

// ===== Round 23 (the user, 25.11): one signature for a seder and a group, and one count =====
// - In a registration group, all the marks of one seder on one day are one registration for the signature: what was marked before
//   the signature and after it is covered by it, by the same registrar on several devices or sign-ins, and by another registrar of
//   that seder and group too. So "waiting for an approval afterwards" is one row per seder and group, never one per registrar.
// - A signature holds only for the groups its signer marked in, in that seder on that day (by user_id, from any device). A signature
//   "for all groups" (group_id NULL) holds for each group he marked in. A signature by someone who marked nothing there is kept and
//   does not count (two old ones in the data, both already covered by an approval afterwards).
// - The count for pay and for the number of sedarim: a seder and group counts once, for one registrar. With signatures, for the signer
//   who marked the most of them; without one, when it was approved afterwards (an approval counts as a signature everywhere) or no
//   signature is required, for the registrar who marked the most. Pay per mark: every registrar gets his own marks.
// - A seder below the group's "registration held" threshold could not be signed; approved afterwards it counts for the registrar's
//   pay only. The attendance table never counts it (the threshold, src/attendance.mjs computeSlot). The server checks the threshold
//   when a declaration is signed; one signed on a device before its marks arrived (queued) is kept without the check, marked
//   threshold_pending (migration 060), and holds only once the group's marks reach the declaration threshold; until then the seder
//   waits for an approval like an unsigned one. Every other declaration passed the check and holds whatever the threshold later.
// The attendance engine (src/cache.mjs) asks validSignaturesSql; the counts (src/declarations.mjs: the registrars' count, a
// registrar's own count, the signatures and what waits for an approval, and through them the assistant, MCP and the bot) use
// signatureUnits over the same facts. The rule is the user's internal guideline: no screen explains who may sign.

/** SQL condition: an attendance event that makes its user "a registrar who marked": applied present or late, not an import, not a staff correction */
export const registeredSql = (e = 'e') => `${e}.outcome = 'applied' AND ${e}.status IN ('present','late') AND ${e}.user_id <> 'import:daata' AND COALESCE(${e}.outcome_reason, '') <> 'staff-edit'`;

/**
 * SQL: the seder, date and group of every signature whose signer marked in that group of that seder on that day, as rows
 * (seder_id, d, g, pending). pending: every such signature arrived below the threshold (threshold_pending), so the unit holds only
 * once the group's marks (present / late) there reach its declaration threshold.
 * dateCond(column) gives the date condition (with the caller's parameters). thresholds: the parameter ($n) holding
 * declarationThresholds() as JSON ({ groupId: n }, no entry = no threshold); with it, a pending unit below the threshold is left out.
 * Without it the rows come with pending, and the caller checks the threshold (the attendance engine, on the day's marks).
 */
export const validSignaturesSql = (dateCond, thresholds = null) => `SELECT x.seder_id, x.on_date::text AS d, x.g, bool_and(x.pending) AS pending FROM (
  SELECT DISTINCT dv.seder_id, dv.on_date, sv.group_id AS g, dv.threshold_pending AS pending FROM seder_declarations dv
  JOIN attendance_events ev ON ev.seder_id = dv.seder_id AND ev.on_date = dv.on_date AND ev.user_id = dv.user_id
  JOIN students sv ON sv.id = ev.student_id
  WHERE ${dateCond('dv.on_date')} AND ${registeredSql('ev')} AND sv.group_id IS NOT NULL AND (dv.group_id IS NULL OR dv.group_id = sv.group_id)) x
  GROUP BY x.seder_id, x.on_date, x.g
  ${thresholds ? `HAVING NOT bool_and(x.pending) OR COALESCE((${thresholds}::jsonb ->> x.g)::int, 0) <= (SELECT count(*) FROM attendance_marks mv JOIN students tv ON tv.id = mv.student_id
    WHERE mv.seder_id = x.seder_id AND mv.on_date = x.on_date AND tv.group_id = x.g AND mv.status IN ('present','late'))` : ''}`;

/** a plain registrar (an unknown user counts as one, as the registrars' count always did); staff marks never need a signature */
export const isRegistrarRole = role => role == null || role === 'registrar';

/**
 * The units of a range: one per seder, date and group that anybody marked in, with who marked how many, the signatures that hold,
 * the approval afterwards, and whom the seder counts for.
 * @param {{ marks: { userId: string, role?: string|null, sederId: string, date: string, groupId: string|null, n: number, first?: string|Date|null }[],
 *           signatures: { userId: string|null, sederId: string, date: string, groupId: string|null, pending?: boolean }[],   // in signing order
 *           waivers: { sederId: string, date: string, groupId: string }[],                                  // groupId '*' = every group
 *           required: (date: string, groupId: string|null) => boolean,
 *           reached?: (date: string, sederId: string, groupId: string|null) => boolean }} facts
 *   pending: the declaration arrived below the threshold (threshold_pending); it holds only where reached (the group's marks there
 *   reach its declaration threshold now; students without a group: the general threshold)
 * @returns {{ units: Map<string, any>, holds: (index: number) => boolean, unitOf: (date: string, sederId: string, groupId: string|null) => any }}
 *   a unit: { date, sederId, groupId, users: Map(userId -> { userId, role, n, first }), signers: userId[] (holding, in signing order),
 *   declared, waived, required, covered (a signature holds or approved), counted (covered or not required), creditTo: userId|null }
 */
export function signatureUnits({ marks, signatures, waivers, required, reached = () => true }) {
  const key = (date, sederId, groupId) => `${date}|${sederId}|${groupId ?? ''}`;
  const units = new Map();
  const bySlot = new Map();
  for (const m of marks) {
    if (!(m.n > 0)) continue;
    const k = key(m.date, m.sederId, m.groupId);
    let u = units.get(k);
    if (!u) {
      u = { key: k, date: m.date, sederId: m.sederId, groupId: m.groupId ?? null, users: new Map(), signers: [], waived: false };
      units.set(k, u);
      const s = `${m.date}|${m.sederId}`;
      if (!bySlot.has(s)) bySlot.set(s, []);
      bySlot.get(s).push(u);
    }
    const cur = u.users.get(m.userId);
    const first = m.first == null ? null : new Date(m.first).getTime();
    u.users.set(m.userId, { userId: m.userId, role: m.role ?? null, n: (cur?.n ?? 0) + m.n, first: cur?.first == null ? first : first == null ? cur.first : Math.min(cur.first, first) });
  }
  const holding = new Set();
  signatures.forEach((s, i) => {
    for (const u of bySlot.get(`${s.date}|${s.sederId}`) ?? []) {
      if (s.groupId != null && s.groupId !== u.groupId) continue;
      if (!(u.users.get(s.userId)?.n > 0) || (s.pending && !reached(u.date, u.sederId, u.groupId))) continue;
      holding.add(i);
      if (!u.signers.includes(s.userId)) u.signers.push(s.userId);
    }
  });
  for (const w of waivers) for (const u of bySlot.get(`${w.date}|${w.sederId}`) ?? []) if (w.groupId === '*' || w.groupId === u.groupId) u.waived = true;
  // the most marks; a tie goes to the earlier signer (a stable sort keeps the signing order), or to whoever marked first
  const most = (list, tie = () => 0) => [...list].sort((a, b) => b.n - a.n || tie(a, b))[0] ?? null;
  const firstMark = (a, b) => (a.first ?? Infinity) - (b.first ?? Infinity) || String(a.userId).localeCompare(String(b.userId));
  for (const u of units.values()) {
    u.declared = u.signers.length > 0;
    u.required = !!required(u.date, u.groupId);
    u.covered = u.declared || u.waived;
    u.counted = !u.required || u.covered;
    const signed = u.signers.map(id => u.users.get(id)).filter(x => x && isRegistrarRole(x.role));
    const registrars = [...u.users.values()].filter(x => isRegistrarRole(x.role));
    u.creditTo = !u.counted ? null : (signed.length ? most(signed) : most(registrars, firstMark))?.userId ?? null;
  }
  return { units, holds: i => holding.has(i), unitOf: (date, sederId, groupId) => units.get(key(date, sederId, groupId)) ?? null };
}
