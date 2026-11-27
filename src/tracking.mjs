// רשימות מעקב: משגיח מסמן תלמידים "למעקב" ברשימות בשם (תלמיד יכול להיות בכמה רשימות), ולכל רשימה התראות וגיליונות משלה.
// מי רואה: מי שהרשימה שלו, מי ששותף בה (צפייה, או גם עריכה), ומנהל / אדמין (הרשאת tracking.manage) שרואה הכל ויוצר רשימות למשגיחים.
// ההתראות: בזמן שנקבע (שעון ניו יורק) מחושבת הנוכחות של היום שלהן, והודעה נשלחת במערכת ובערוצים שנבחרו, דרך מנגנון התזכורות
//   (src/reminders.mjs: notice + fireDue, עם אותם מייל, סמס ו־וואטסאפ). בשבת וביום טוב לא נשלח דבר: מה שהגיע זמנו נשלח מיד אחרי.
//   התנאים ("לא נכח יום שלם בלי אישור", "נכח ביותר מ־X סדרים", כל כלל אחר) רצים בסינון המשותף (src/filters.mjs).
// הגיליונות: src/tracking-sheets.mjs.
import { audit, loadPrincipal, displayNames, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope, attendanceReport } from './staff.mjs';
import { matchStudents, filterLookups } from './filters.mjs';
import { recordFault } from './faults.mjs';
import { disabledFeatures } from './features.mjs';
import { intlPhone, validEmail } from './phones.mjs';
import { localDate, addDays, hebrewDate } from './schedule.mjs';
import { normalizeFilter, flatRules, describeFilter } from '../public/filter-core.mjs';
import { KINDS, DAY_ONLY, CHANNELS, COLORS, cleanSchedule, alertText, scheduleText, KIND_LABEL } from '../public/tracking-shared.mjs';
import { nextRun, restAt, nextAllowed, dayInfo, composeMessage, filterFor, spanRange, dataDay } from './tracking-core.mjs';
import { trackingSheets } from './tracking-sheets.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const iso = v => (v ? new Date(v).toISOString() : null);
const uniq = v => [...new Set((Array.isArray(v) ? v : v == null ? [] : [v]).map(x => String(x).trim()).filter(Boolean))];
const MAX_LISTS = 100, MAX_MEMBERS = 500, MAX_ALERTS = 20;
const needStaff = me => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה'); };
export const canAll = me => can(me, 'tracking.manage');

/** הגישה של משתמש לרשימה: manage (מנהל) / owner / edit / view / null */
export function accessOf(me, list) {
  if (!me || !list || !can(me, 'students.view_full')) return null;
  if (canAll(me)) return 'manage';
  if (list.owner_id === me.id) return 'owner';
  const sh = (list.shares ?? []).find(x => x.userId === me.id);
  return sh ? (sh.edit ? 'edit' : 'view') : null;
}
const canEdit = acc => acc === 'manage' || acc === 'owner' || acc === 'edit';
const canAdmin = acc => acc === 'manage' || acc === 'owner';

/** רשימת כתובות מהדפדפן, עם בדיקה (כמו בתזכורות) */
function targetList(v, channel) {
  return uniq(Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).slice(0, 5).map(x => {
    if (channel === 'email') { if (!validEmail(x)) throw fail(400, `כתובת מייל לא תקינה: ${x}`); return x.toLowerCase(); }
    const p = intlPhone(x);
    if (!p) throw fail(400, `מספר טלפון לא תקין: ${x}`);
    return p;
  });
}

/**
 * @param {{ db: any, reminders: { notice: Function, fireDue: Function }, now?: () => Date, demo?: boolean, routes?: any, sheetApi?: Function, tokenOf?: Function, baseUrl?: string, sheetOptions?: object }} deps
 */
export function trackingModule({ db, reminders, now = () => new Date(), demo = false, routes = null, sheetApi, tokenOf, baseUrl, sheetOptions = {} }) {
  /** אנשי צוות שאפשר לתת להם רשימה, לשתף איתם או לשלוח להם התראה: משתמשים פעילים שרואים תלמידים */
  async function staffList() {
    const rows = (await db.query(`SELECT u.id, u.display_name, u.role, u.email, u.phone,
        (SELECT granted FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'students.view_full') AS view_full
      FROM users u WHERE u.is_active AND u.deleted_at IS NULL ORDER BY u.display_name`)).rows;
    return rows.filter(u => u.view_full ?? u.role !== 'registrar');
  }

  async function getList(me, id, { edit = false, admin = false } = {}) {
    needStaff(me);
    const list = Number.isInteger(Number(id)) ? (await db.query('SELECT * FROM tracking_lists WHERE id = $1', [Number(id)])).rows[0] : null;
    const acc = accessOf(me, list);
    if (!list || !acc) throw fail(404, 'רשימת המעקב לא נמצאה');
    if (admin && !canAdmin(acc)) throw fail(403, 'רק מי שהרשימה שלו, או מנהל, יכול לעשות את זה');
    if (edit && !canEdit(acc)) throw fail(403, 'הרשימה שותפה איתך לצפייה בלבד');
    return { ...list, access: acc };
  }

  const sheets = trackingSheets({ db, demo, routes, now, getList, ...(sheetApi ? { api: sheetApi } : {}), ...(tokenOf ? { tokenOf } : {}), ...(baseUrl ? { baseUrl } : {}), ...sheetOptions });

  /** הרשימות שהמשתמש רואה */
  async function visibleLists(me, { owner = null } = {}) {
    const all = canAll(me);
    const rows = (await db.query(`SELECT l.*, u.display_name AS owner_name FROM tracking_lists l LEFT JOIN users u ON u.id = l.owner_id
      WHERE ($1 OR l.owner_id = $2 OR l.shares @> $3::jsonb) ORDER BY (l.owner_id = $2) DESC, l.title`, [all, me.id, JSON.stringify([{ userId: me.id }])])).rows;
    return rows.filter(l => !owner || owner === 'all' || (owner === 'me' ? l.owner_id === me.id || (l.shares ?? []).some(x => x.userId === me.id) : l.owner_id === owner));
  }

  const membersOf = async ids => {
    if (!ids.length) return new Map();
    const rows = (await db.query('SELECT list_id, student_id, note, added_at FROM tracking_members WHERE list_id = ANY($1)', [ids])).rows;
    const out = new Map(ids.map(id => [Number(id), []]));
    for (const r of rows) out.get(Number(r.list_id))?.push(r);
    return out;
  };
  const userNames = async () => new Map((await db.query('SELECT id, display_name FROM users')).rows.map(u => [u.id, u.display_name]));

  function shapeAlert(a, me, names, list) {
    const mine = a.user_id === me.id;
    return { id: Number(a.id), listId: Number(a.list_id), kind: a.kind, kindLabel: KIND_LABEL[a.kind], title: a.title ?? null, options: a.options ?? {}, schedule: cleanSchedule(a.schedule),
      scheduleText: scheduleText(a.schedule), text: alertText(a, describeFilter), channels: a.channels ?? [], targets: mine ? a.targets ?? null : null, userId: a.user_id, userName: names.get(a.user_id) ?? null,
      active: a.active, nextRunAt: iso(a.next_run_at), lastRunAt: iso(a.last_run_at), lastResult: a.last_result ?? null, mine, canEdit: mine || canEdit(list.access) };
  }

  async function shapeList(l, me, { members, scopeIds, names, alerts = [], sheetRows = [] }) {
    const acc = accessOf(me, l);
    const visible = members.filter(m => scopeIds.has(m.student_id));
    const listWithAcc = { ...l, access: acc };
    return { id: Number(l.id), title: l.title, note: l.note ?? null, color: l.color ?? COLORS[Number(l.id) % COLORS.length], ownerId: l.owner_id, ownerName: names.get(l.owner_id) ?? l.owner_name ?? null,
      mine: l.owner_id === me.id, access: acc, canEdit: canEdit(acc), canAdmin: canAdmin(acc),
      shares: (l.shares ?? []).map(x => ({ userId: x.userId, name: names.get(x.userId) ?? x.userId, edit: !!x.edit })),
      count: visible.length, hidden: members.length - visible.length, studentIds: visible.map(m => m.student_id),
      alerts: alerts.filter(a => canEdit(acc) || a.user_id === me.id).map(a => shapeAlert(a, me, names, listWithAcc)),
      sheets: sheetRows.map(sheets.shape), createdAt: iso(l.created_at), updatedAt: iso(l.updated_at) };
  }

  // ===== תמונת המצב של התלמידים ברשימה: היום, השבוע, מתחילת השנה, רצף =====
  async function memberStatus(me, list, members) {
    const scope = await studentsInScope(db, me);
    const byId = new Map(scope.map(s => [s.id, s]));
    const visible = members.filter(m => byId.has(m.student_id));
    const ids = visible.map(m => m.student_id);
    if (!ids.length) return [];
    const today = localDate(now());
    const yearStart = await getSetting(db, 'report_start', '2026-10-12');
    const year = await attendanceReport(db, me, { from: yearStart <= today ? yearStart : today, to: today, studentIds: ids });
    const repOf = new Map(year.students.map(s => [s.id, s]));
    const idxIn = (a, b) => year.slots.map((sl, i) => (sl.date >= a && sl.date <= b ? i : -1)).filter(i => i >= 0);
    const tIdx = idxIn(today, today), wIdx = idxIn(addDays(today, -6), today);
    const other = (await db.query(`SELECT m.student_id, l.id, l.title, l.color, l.owner_id, l.shares FROM tracking_members m JOIN tracking_lists l ON l.id = m.list_id WHERE m.student_id = ANY($1) AND l.id <> $2`, [ids, list.id])).rows
      .filter(r => accessOf(me, r));
    const names = displayNames(scope);
    return visible.map(m => {
      const s = byId.get(m.student_id);
      const st = repOf.get(m.student_id);
      let streak = 0;
      for (let i = (st?.cells.length ?? 0) - 1; i >= 0; i--) { const c = st.cells[i]; if (c === 'A') streak++; else if (c === 'P' || c === 'L' || c === 'R') break; }
      const t = dayInfo(st, year.slots, tIdx, year.rules);
      const w = dayInfo(st, year.slots, wIdx, year.rules);
      return { id: s.id, name: names.get(s.id), group: s.group_name ?? null, groupId: s.group_id ?? null, yeshiva: s.yeshiva_name ?? null, photoV: s.photo_v == null ? null : Number(s.photo_v), phone: s.phone ?? null,
        status: s.status ?? 'active', note: m.note ?? null, addedAt: iso(m.added_at),
        today: tIdx.map(i => ({ name: year.slots[i].shortName ?? year.slots[i].name, code: st?.cells[i] ?? '', minutes: st?.minutes[i] ?? null, ...(st?.approved?.[i] ? { approved: true } : {}) })),
        todayInfo: { held: t.held, attended: t.attended, approved: t.approved, allDayAbsent: t.allDayAbsent },
        week: { actual: w.summary.actual, attended: w.attended, held: w.held }, year: st?.overall ? { actual: st.overall.actual, primary: st.overall.primary, color: st.overall.color } : null, streak,
        lists: other.filter(r => r.student_id === s.id).map(r => ({ id: Number(r.id), title: r.title, color: r.color })) };
    }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he'));
  }

  // ===== שמירה =====
  async function saveList(me, body) {
    needStaff(me);
    const id = body.id != null && body.id !== '' ? Number(body.id) : null;
    const prev = id ? await getList(me, id, { edit: true }) : null;
    const title = text(body.title ?? prev?.title ?? '', 120);
    if (!title) throw fail(400, 'צריך לתת שם לרשימה');
    const note = body.note !== undefined ? text(body.note, 1000) || null : prev?.note ?? null;
    let owner = prev?.owner_id ?? me.id;
    const staff = body.ownerId || body.shares !== undefined ? await staffList() : null;
    if (body.ownerId && body.ownerId !== owner) {
      if (!canAll(me)) throw fail(403, 'רק מנהל יכול ליצור רשימה למשגיח אחר או להעביר רשימה');
      if (!staff.some(u => u.id === body.ownerId)) throw fail(400, 'המשתמש לא נמצא, או שאינו רואה תלמידים');
      owner = body.ownerId;
    }
    let shares = prev?.shares ?? [];
    if (body.shares !== undefined) {
      if (prev && !canAdmin(prev.access)) throw fail(403, 'רק מי שהרשימה שלו יכול לשנות עם מי היא משותפת');
      const ok = new Set(staff.map(u => u.id));
      const seen = new Set();
      shares = (Array.isArray(body.shares) ? body.shares : []).map(x => (typeof x === 'string' ? { userId: x, edit: false } : { userId: String(x?.userId ?? ''), edit: x?.edit === true }))
        .filter(x => ok.has(x.userId) && x.userId !== owner && !seen.has(x.userId) && seen.add(x.userId)).slice(0, 40);
    }
    const count = (await db.query('SELECT count(*)::int AS n FROM tracking_lists WHERE owner_id = $1', [owner])).rows[0].n;
    const color = COLORS.includes(body.color) ? body.color : prev?.color ?? COLORS[count % COLORS.length];
    let rid = id;
    if (prev) {
      await db.query('UPDATE tracking_lists SET title = $2, note = $3, color = $4, owner_id = $5, shares = $6, updated_at = now() WHERE id = $1', [id, title, note, color, owner, JSON.stringify(shares)]);
      if (owner !== prev.owner_id) {
        await db.query('UPDATE tracking_alerts SET user_id = $2 WHERE list_id = $1 AND user_id = $3', [id, owner, prev.owner_id]);
        await db.query("UPDATE shared_sheets SET created_by = $2 WHERE id IN (SELECT id FROM tracking_sheets WHERE list_id = $1)", [id, owner]);
      }
    } else {
      if (count >= MAX_LISTS) throw fail(400, `אפשר עד ${MAX_LISTS} רשימות מעקב למשתמש`);
      rid = Number((await db.query('INSERT INTO tracking_lists (owner_id, title, note, color, shares, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [owner, title, note, color, JSON.stringify(shares), me.id])).rows[0].id);
    }
    await audit(db, { userId: me.id, action: prev ? 'tracking.update' : 'tracking.create', entity: 'tracking_list', entityId: String(rid), after: { title, owner, shares: shares.length } });
    let added = 0;
    if (!prev && body.studentIds) added = (await changeMembers(me, { id: rid, add: body.studentIds, note: body.memberNote })).added;
    await sheets.noteListChange(rid);
    return { ok: true, id: rid, added };
  }

  async function deleteList(me, id) {
    const list = await getList(me, id, { admin: true });
    await db.query('UPDATE shared_sheets SET archived_at = now() WHERE id IN (SELECT id FROM tracking_sheets WHERE list_id = $1)', [list.id]);
    await db.query('DELETE FROM tracking_lists WHERE id = $1', [list.id]);
    await audit(db, { userId: me.id, action: 'tracking.delete', entity: 'tracking_list', entityId: String(list.id), before: { title: list.title, owner: list.owner_id } });
    return { ok: true };
  }

  /** הוספה והסרה של תלמידים, והערה ("למה במעקב"). רק תלמידים שהעורך רשאי לראות. */
  async function changeMembers(me, body) {
    const list = await getList(me, body.id, { edit: true });
    const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
    const add = uniq(body.add).filter(id => scope.has(id));
    const remove = uniq(body.remove).filter(id => scope.has(id));
    const skipped = uniq(body.add).length - add.length;
    if (!add.length && !remove.length && !body.notes && skipped) throw fail(404, 'התלמיד לא נמצא, או שאין לך הרשאה לראות אותו');
    const have = (await db.query('SELECT count(*)::int AS n FROM tracking_members WHERE list_id = $1', [list.id])).rows[0].n;
    if (have + add.length - remove.length > MAX_MEMBERS) throw fail(400, `אפשר עד ${MAX_MEMBERS} תלמידים ברשימה`);
    const note = body.note !== undefined ? text(body.note, 300) || null : null;
    let added = 0;
    for (const sid of add) added += (await db.query('INSERT INTO tracking_members (list_id, student_id, note, added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING student_id', [list.id, sid, note, me.id])).rows.length;
    const removed = remove.length ? (await db.query('DELETE FROM tracking_members WHERE list_id = $1 AND student_id = ANY($2) RETURNING student_id', [list.id, remove])).rows.length : 0;
    let noted = 0;
    if (body.notes && typeof body.notes === 'object') {
      for (const [sid, n] of Object.entries(body.notes).slice(0, MAX_MEMBERS)) {
        if (!scope.has(sid)) continue;
        noted += (await db.query('UPDATE tracking_members SET note = $3 WHERE list_id = $1 AND student_id = $2 RETURNING student_id', [list.id, sid, text(n, 300) || null])).rows.length;
      }
    }
    if (added || removed || noted) {
      await db.query('UPDATE tracking_lists SET updated_at = now() WHERE id = $1', [list.id]);
      await audit(db, { userId: me.id, action: 'tracking.members', entity: 'tracking_list', entityId: String(list.id), after: { added: add.slice(0, 50), removed: remove.slice(0, 50), noted } });
      await sheets.noteListChange(list.id);
    }
    const count = (await db.query('SELECT count(*)::int AS n FROM tracking_members WHERE list_id = $1', [list.id])).rows[0].n;
    return { ok: true, added, removed, noted, skipped, count };
  }

  // ===== התראות =====
  function cleanOptions(kind, raw, me) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const out = { order: o.order === 'worst' ? 'worst' : 'name' };
    out.span = DAY_ONLY.has(kind) || kind === 'filter' ? (o.span === 'yesterday' ? 'yesterday' : 'day') : ['day', 'yesterday', 'week'].includes(o.span) ? o.span : 'day';
    if (kind === 'improved') { const n = Math.round(Number(o.min ?? 3)); out.min = Number.isFinite(n) ? Math.min(20, Math.max(0, n)) : 3; }
    if (kind === 'filter') {
      const f = normalizeFilter(o.filter);
      if (!f) throw fail(400, 'צריך לבחור לפחות כלל אחד בסינון');
      if (JSON.stringify(f).length > 20_000) throw fail(400, 'הסינון ארוך מדי');
      if (!can(me, 'smart.view') && flatRules(f).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      out.filter = f;
    }
    if (kind !== 'summary') out.onlyNew = o.onlyNew === true;
    return out;
  }

  async function saveAlert(me, body) {
    needStaff(me);
    const id = body.id ? Number(body.id) : null;
    const prev = id ? (await db.query('SELECT * FROM tracking_alerts WHERE id = $1', [id])).rows[0] : null;
    if (id && !prev) throw fail(404, 'ההתראה לא נמצאה');
    const list = await getList(me, prev?.list_id ?? body.listId);
    if (prev && prev.user_id !== me.id && !canEdit(list.access)) throw fail(403, 'אין הרשאה לשנות התראה של משתמש אחר');
    let userId = prev?.user_id ?? me.id;
    if (body.userId && body.userId !== userId) {
      if (!canEdit(list.access)) throw fail(403, 'אפשר לקבוע התראה רק לעצמך');
      const allowed = new Set([list.owner_id, me.id, ...(list.shares ?? []).map(x => x.userId)]);
      if (!allowed.has(body.userId) && !canAll(me)) throw fail(400, 'אפשר לשלוח התראה רק למי שהרשימה שלו או ששותף בה');
      const target = await loadPrincipal(db, body.userId);
      if (!target || !accessOf(target, list)) throw fail(400, 'למשתמש הזה אין גישה לרשימה. אפשר לשתף אותו בה קודם.');
      userId = body.userId;
    }
    const kind = KINDS.has(body.kind) ? body.kind : prev?.kind ?? 'summary';
    const options = cleanOptions(kind, body.options ?? (kind === prev?.kind ? prev?.options : {}), me);
    const schedule = cleanSchedule(body.schedule ?? prev?.schedule);
    const channels = Array.isArray(body.channels) ? uniq(body.channels).filter(c => CHANNELS.includes(c)) : prev?.channels ?? [];
    let targets = null;
    if (userId === me.id && body.targets && typeof body.targets === 'object') {
      targets = {};
      for (const ch of channels) { const l = targetList(body.targets[ch], ch); if (l.length) targets[ch] = l; }
      if (!Object.keys(targets).length) targets = null;
    } else if (body.targets === undefined && prev && prev.user_id === userId) targets = prev.targets;
    const recipient = userId === me.id ? me : (await db.query('SELECT display_name AS name, email, phone FROM users WHERE id = $1', [userId])).rows[0] ?? {};
    for (const ch of channels) if (!(targets?.[ch]?.length) && !(ch === 'email' ? recipient.email : recipient.phone)) throw fail(400, `${userId === me.id ? 'אין לך' : `ל${recipient.name ?? 'משתמש'} אין`} ${ch === 'email' ? 'כתובת מייל' : 'מספר טלפון'} במערכת`);
    const title = body.title !== undefined ? text(body.title, 120) || null : prev?.title ?? null;
    const active = body.active !== undefined ? body.active !== false : prev?.active ?? true;
    const next = active ? nextRun(schedule, now()) : null;
    const values = [kind, title, JSON.stringify(options), JSON.stringify(schedule), channels, targets ? JSON.stringify(targets) : null, active, next, userId];
    let rid = id;
    if (prev) {
      await db.query(`UPDATE tracking_alerts SET kind = $2, title = $3, options = $4, schedule = $5, channels = $6, targets = $7, active = $8, next_run_at = $9, user_id = $10, updated_at = now()
        ${prev.kind !== kind ? ', last_ids = NULL' : ''} WHERE id = $1`, [id, ...values]);
    } else {
      if ((await db.query('SELECT count(*)::int AS n FROM tracking_alerts WHERE list_id = $1', [list.id])).rows[0].n >= MAX_ALERTS) throw fail(400, `אפשר עד ${MAX_ALERTS} התראות לרשימה`);
      rid = Number((await db.query(`INSERT INTO tracking_alerts (kind, title, options, schedule, channels, targets, active, next_run_at, user_id, list_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [...values, list.id, me.id])).rows[0].id);
    }
    await audit(db, { userId: me.id, action: prev ? 'tracking.alert.update' : 'tracking.alert.create', entity: 'tracking_list', entityId: String(list.id), after: { alert: rid, kind, schedule, channels, userId, active } });
    return { ok: true, id: rid, nextRunAt: iso(next) };
  }

  /** התלמידים של הרשימה שבהיקף של המקבל, עם מצב היום (או השבוע) שלהם */
  async function gather(list, principal, span, day) {
    const memberIds = new Set((await db.query('SELECT student_id FROM tracking_members WHERE list_id = $1', [list.id])).rows.map(r => r.student_id));
    const scope = (await studentsInScope(db, principal)).filter(s => memberIds.has(s.id) && s.status !== 'left');
    const [from, to] = spanRange(span, day);
    const rep = await attendanceReport(db, principal, { from, to, studentIds: scope.map(s => s.id) });
    const byId = new Map(rep.students.map(s => [s.id, s]));
    const all = rep.slots.map((_, i) => i);
    const dates = [...new Set(rep.slots.map(sl => sl.date))];
    const names = displayNames(scope);
    const rows = scope.map(s => {
      const st = byId.get(s.id);
      return { id: s.id, name: st?.name ?? names.get(s.id), yeshiva: st?.yeshiva ?? s.yeshiva_name ?? null, info: dayInfo(st, rep.slots, all, rep.rules),
        absentDays: span === 'week' ? dates.filter(d => dayInfo(st, rep.slots, all.filter(i => rep.slots[i].date === d), rep.rules).allDayAbsent).length : 0 };
    });
    return { rows, scope };
  }

  /**
   * ריצה אחת של התראה (או "שלח עכשיו"): מכינה את ההודעה, ושולחת אותה במערכת ובערוצים, מיד או אחרי שבת / יום טוב.
   * alert: שורה מ־tracking_alerts, או התראה זמנית ({ list_id, user_id, kind, options, channels }). at: מועד ההתראה (קובע את יום הנתונים).
   * preview: רק הנוסח, בלי לשלוח ובלי לשמור.
   */
  async function runAlert(alert, { at = null, force = false, preview = false, by = null } = {}) {
    const principal = await loadPrincipal(db, alert.user_id);
    const list = (await db.query('SELECT * FROM tracking_lists WHERE id = $1', [alert.list_id])).rows[0];
    if (!principal || !list || !accessOf(principal, list)) {
      if (alert.id && !preview) await db.query('UPDATE tracking_alerts SET last_run_at = $2, last_result = $3 WHERE id = $1', [alert.id, now(), 'לא נשלח: למקבל אין (כבר) גישה לרשימה']);
      return { skipped: 'access' };
    }
    const kind = KINDS.has(alert.kind) ? alert.kind : 'summary';
    const opts = alert.options ?? {};
    const span = DAY_ONLY.has(kind) || kind === 'filter' ? (opts.span === 'yesterday' ? 'yesterday' : 'day') : opts.span ?? 'day';
    const runAt = at ? new Date(at) : now();
    const day = dataDay(span, runAt);
    const { rows, scope } = await gather(list, principal, span, day);
    let matched = null;
    if (kind !== 'summary') {
      const f = filterFor(kind, opts);
      const smartOk = can(principal, 'smart.view') || !flatRules(normalizeFilter(f)).some(r => r.field.startsWith('smart'));
      matched = f && smartOk ? (await matchStudents(db, principal, f, { today: day, students: scope })) ?? new Set() : new Set();
    }
    let fresh = matched;
    if (matched && opts.onlyNew && !force) { const before = new Set(alert.last_ids ?? []); fresh = new Set([...matched].filter(id => !before.has(id))); }
    const t = now();
    const held = !preview && restAt(t);
    const deliverAt = held ? nextAllowed(t) : t;
    const ruleText = kind === 'filter' && opts.filter ? describeFilter(opts.filter, await filterLookups(db, principal).catch(() => ({}))) : '';
    const msg = composeMessage({ kind, list, rows, matched: fresh, span, day, sendDay: localDate(deliverAt), min: opts.min ?? 3, order: opts.order, ruleText, alertTitle: alert.title ?? '', force });
    if (preview) return { title: msg?.title ?? null, body: msg?.body ?? null, students: rows.length, day, nothing: !msg, noAttendance: !rows.some(r => r.info.held) };
    if (alert.id) await db.query('UPDATE tracking_alerts SET last_run_at = $2, last_ids = $3, last_result = $4 WHERE id = $1',
      [alert.id, t, matched ? [...matched].slice(0, 2000) : null, msg ? `${msg.title}${held ? ' (יישלח במוצאי שבת / יום טוב)' : ''}` : 'נבדק: אין מה לדווח']);
    if (!msg) return { sent: false, day };
    const noticeId = await reminders.notice(alert.user_id, { title: msg.title, body: msg.body, channels: alert.channels ?? [], targets: alert.targets ?? null, dueAt: deliverAt, createdBy: by ?? alert.user_id,
      context: { type: 'link', path: `/tracking/${list.id}/history`, label: list.title } });
    await db.query(`INSERT INTO tracking_sent (list_id, alert_id, user_id, kind, for_date, title, body, student_ids, channels, notice_id, deliver_at, held, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [list.id, alert.id ?? null, alert.user_id, kind, day, msg.title, msg.body, msg.ids.slice(0, 500), alert.channels ?? [], noticeId, deliverAt, held, by]);
    await reminders.fireDue();
    return { sent: true, noticeId, title: msg.title, body: msg.body, held, deliverAt: deliverAt.toISOString(), day };
  }

  /** כל ההתראות שהגיע זמנן. כל אחת נתפסת לפני הריצה, כדי שלא תרוץ פעמיים גם כשרצים כמה תהליכים. */
  async function runDue() {
    if ((await disabledFeatures(db)).includes('tracking')) return 0;
    const due = (await db.query('SELECT * FROM tracking_alerts WHERE active AND next_run_at IS NOT NULL AND next_run_at <= $1 ORDER BY next_run_at LIMIT 50', [now()])).rows;
    let n = 0;
    for (const a of due) {
      const scheduled = new Date(a.next_run_at);
      const claimed = (await db.query('UPDATE tracking_alerts SET next_run_at = $2 WHERE id = $1 AND next_run_at = $3 RETURNING id', [a.id, nextRun(a.schedule, now()), a.next_run_at])).rows.length;
      if (!claimed) continue;
      // השרת לא פעל יותר מ־36 שעות: לא שולחים נתונים ישנים
      if (now().getTime() - scheduled.getTime() > 36 * 3600_000) { await db.query("UPDATE tracking_alerts SET last_result = 'דולג: השרת לא פעל במועד' WHERE id = $1", [a.id]); continue; }
      try { if ((await runAlert(a, { at: scheduled })).sent) n++; } catch (error) {
        console.error('tracking alert', error.message);
        await recordFault(db, { kind: 'tracking', severity: 'warn', summary: 'התראה של רשימת מעקב לא רצה.', details: { alert: Number(a.id), list: Number(a.list_id), error: String(error.message).slice(0, 200) }, userId: a.user_id }).catch(() => {});
      }
    }
    return n;
  }

  // ===== מה שהמסכים צריכים =====
  async function listsPayload(me, owner) {
    const lists = await visibleLists(me, { owner });
    const ids = lists.map(l => Number(l.id));
    const members = await membersOf(ids);
    const scopeIds = new Set((await studentsInScope(db, me)).map(s => s.id));
    const names = await userNames();
    const alerts = ids.length ? (await db.query('SELECT * FROM tracking_alerts WHERE list_id = ANY($1) ORDER BY id', [ids])).rows : [];
    const sheetRows = ids.length ? (await db.query('SELECT * FROM tracking_sheets WHERE list_id = ANY($1) ORDER BY kind, created_at', [ids])).rows : [];
    const out = [];
    for (const l of lists) out.push(await shapeList(l, me, { members: members.get(Number(l.id)) ?? [], scopeIds, names, alerts: alerts.filter(a => Number(a.list_id) === Number(l.id)), sheetRows: sheetRows.filter(s => Number(s.list_id) === Number(l.id)) }));
    return out;
  }

  const routesOut = {
    'GET /api/tracking': async ({ me, url }) => {
      needStaff(me);
      const all = canAll(me);
      const owner = all ? url.searchParams.get('owner') || 'me' : 'me';
      const lists = await listsPayload(me, owner);
      const staff = all ? (await staffList()).map(u => ({ id: u.id, name: u.display_name, role: u.role })) : null;
      // לכל רשימה: כמה לא נכחו היום באף סדר (למבט מהיר)
      const today = localDate(now());
      const allIds = [...new Set(lists.flatMap(l => l.studentIds))];
      if (allIds.length) {
        const rep = await attendanceReport(db, me, { from: today, to: today, studentIds: allIds });
        const idx = rep.slots.map((_, i) => i);
        const absent = new Set(rep.students.filter(st => dayInfo(st, rep.slots, idx, rep.rules).allDayAbsent).map(st => st.id));
        for (const l of lists) l.absentToday = l.studentIds.filter(id => absent.has(id)).length;
      }
      return { lists, canManageAll: all, owner, staff, me: me.id, export: can(me, 'export') };
    },
    'GET /api/tracking/list': async ({ me, url }) => {
      const list = await getList(me, url.searchParams.get('id'));
      const members = (await membersOf([Number(list.id)])).get(Number(list.id)) ?? [];
      const scopeIds = new Set((await studentsInScope(db, me)).map(s => s.id));
      const names = await userNames();
      const alerts = (await db.query('SELECT * FROM tracking_alerts WHERE list_id = $1 ORDER BY id', [list.id])).rows;
      const sheetRows = (await db.query('SELECT * FROM tracking_sheets WHERE list_id = $1 ORDER BY kind, created_at', [list.id])).rows;
      const shaped = await shapeList(list, me, { members, scopeIds, names, alerts, sheetRows });
      const sent = (await db.query(`SELECT * FROM tracking_sent WHERE list_id = $1 ${canEdit(list.access) ? '' : 'AND user_id = $2'} ORDER BY created_at DESC LIMIT 60`, canEdit(list.access) ? [list.id] : [list.id, me.id])).rows
        .map(r => ({ id: Number(r.id), kind: r.kind, kindLabel: KIND_LABEL[r.kind] ?? r.kind, title: r.title, body: r.body, forDate: r.for_date ? new Date(r.for_date).toISOString().slice(0, 10) : null, channels: r.channels ?? [],
          userName: names.get(r.user_id) ?? null, deliverAt: iso(r.deliver_at), held: r.held, manual: !!r.created_by, createdAt: iso(r.created_at), students: (r.student_ids ?? []).length }));
      const staff = canAdmin(list.access) || canEdit(list.access) ? (await staffList()).map(u => ({ id: u.id, name: u.display_name, role: u.role, hasEmail: !!u.email, hasPhone: !!u.phone })) : null;
      return { list: shaped, members: await memberStatus(me, list, members), sent, staff, me: me.id, myEmail: me.email ?? null, myPhone: me.phone ?? null, export: can(me, 'export'), canManageAll: canAll(me) };
    },
    'POST /api/tracking/save': async ({ me, body }) => saveList(me, body ?? {}),
    'POST /api/tracking/delete': async ({ me, body }) => deleteList(me, body?.id),
    'POST /api/tracking/members': async ({ me, body }) => changeMembers(me, body ?? {}),
    /** לחלונית "למעקב": הרשימות שאפשר להוסיף אליהן, וכמה מהתלמידים שנבחרו כבר בכל אחת */
    'GET /api/tracking/pick': async ({ me, url }) => {
      needStaff(me);
      const ids = uniq((url.searchParams.get('ids') ?? '').split(',')).slice(0, 500);
      const lists = (await visibleLists(me, { owner: canAll(me) ? 'all' : 'me' })).filter(l => canEdit(accessOf(me, l)));
      const mem = await membersOf(lists.map(l => Number(l.id)));
      const names = await userNames();
      return { lists: lists.map(l => { const m = mem.get(Number(l.id)) ?? []; const set = new Set(m.map(x => x.student_id));
        return { id: Number(l.id), title: l.title, color: l.color ?? COLORS[Number(l.id) % COLORS.length], count: m.length, has: ids.filter(id => set.has(id)).length, mine: l.owner_id === me.id, ownerName: names.get(l.owner_id) ?? null }; })
        .sort((a, b) => Number(b.mine) - Number(a.mine) || b.has - a.has || a.title.localeCompare(b.title, 'he')), canManageAll: canAll(me) };
    },
    /** לסימון הקטן ליד שם של תלמיד: באילו רשימות (שהמשתמש רואה) כל תלמיד נמצא */
    'GET /api/tracking/marks': async ({ me }) => {
      needStaff(me);
      const lists = await visibleLists(me, { owner: 'all' });
      const mem = await membersOf(lists.map(l => Number(l.id)));
      const marks = {};
      for (const [lid, rows] of mem) for (const r of rows) (marks[r.student_id] ??= []).push(lid);
      return { marks, lists: Object.fromEntries(lists.map(l => [Number(l.id), { title: l.title, color: l.color ?? COLORS[Number(l.id) % COLORS.length], owner: l.owner_name ?? null,
        mine: l.owner_id === me.id || (l.shares ?? []).some(x => x.userId === me.id) }])) };
    },
    /** באילו רשימות התלמיד נמצא (לכרטיס התלמיד) */
    'GET /api/tracking/student': async ({ me, url }) => {
      needStaff(me);
      const id = String(url.searchParams.get('id') ?? '');
      if (!(await studentInScope(db, me, id))) throw fail(404, 'התלמיד לא נמצא');   // round 22: one student's card, test group or not
      const rows = (await db.query('SELECT l.*, m.note AS member_note, m.added_at FROM tracking_members m JOIN tracking_lists l ON l.id = m.list_id WHERE m.student_id = $1 ORDER BY l.title', [id])).rows.filter(l => accessOf(me, l));
      const names = await userNames();
      return { lists: rows.map(l => ({ id: Number(l.id), title: l.title, color: l.color ?? COLORS[Number(l.id) % COLORS.length], ownerName: names.get(l.owner_id) ?? null, mine: l.owner_id === me.id, note: l.member_note ?? null, addedAt: iso(l.added_at) })) };
    },
    'POST /api/tracking/alerts/save': async ({ me, body }) => saveAlert(me, body ?? {}),
    'POST /api/tracking/alerts/delete': async ({ me, body }) => {
      needStaff(me);
      const a = (await db.query('SELECT * FROM tracking_alerts WHERE id = $1', [Number(body?.id)])).rows[0];
      if (!a) throw fail(404, 'ההתראה לא נמצאה');
      const list = await getList(me, a.list_id);
      if (a.user_id !== me.id && !canEdit(list.access)) throw fail(403, 'אין הרשאה');
      await db.query('DELETE FROM tracking_alerts WHERE id = $1', [a.id]);
      await audit(db, { userId: me.id, action: 'tracking.alert.delete', entity: 'tracking_list', entityId: String(list.id), after: { alert: Number(a.id) } });
      return { ok: true };
    },
    /**
     * "שלח עכשיו": alertId = התראה קיימת (בערוצים שלה, אל המקבל שלה); בלי alertId = הודעה אליי, מהסוג שנבחר (ברירת מחדל: סיכום היום, במערכת בלבד).
     */
    'POST /api/tracking/run': async ({ me, body }) => {
      const b = body ?? {};
      if (b.alertId) {
        const a = (await db.query('SELECT * FROM tracking_alerts WHERE id = $1', [Number(b.alertId)])).rows[0];
        if (!a) throw fail(404, 'ההתראה לא נמצאה');
        const list = await getList(me, a.list_id);
        if (a.user_id !== me.id && !canEdit(list.access)) throw fail(403, 'אין הרשאה');
        return { ok: true, ...(await runAlert(a, { force: true, by: me.id })) };
      }
      const list = await getList(me, b.listId);
      const kind = KINDS.has(b.kind) ? b.kind : 'summary';
      const channels = Array.isArray(b.channels) ? uniq(b.channels).filter(c => CHANNELS.includes(c)) : [];
      for (const ch of channels) if (!(ch === 'email' ? me.email : me.phone)) throw fail(400, ch === 'email' ? 'אין לך כתובת מייל במערכת' : 'אין לך מספר טלפון במערכת');
      return { ok: true, ...(await runAlert({ list_id: list.id, user_id: me.id, kind, options: cleanOptions(kind, b.options, me), channels, title: text(b.title, 120) || null }, { force: true, by: me.id })) };
    },
    /** הנוסח בלי לשלוח (בחלונית ההתראה, ובחיבורים) */
    'POST /api/tracking/preview': async ({ me, body }) => {
      const b = body ?? {};
      const list = await getList(me, b.listId);
      const kind = KINDS.has(b.kind) ? b.kind : 'summary';
      return { ok: true, ...(await runAlert({ list_id: list.id, user_id: me.id, kind, options: cleanOptions(kind, b.options, me), title: text(b.title, 120) || null }, { force: true, preview: true })) };
    },
    /** משבצת בלוח הבקרה: הרשימות שלי ומה קרה בהן היום */
    'GET /api/tracking/today': async ({ me }) => {
      needStaff(me);
      const lists = (await visibleLists(me, { owner: 'me' })).slice(0, 30);
      const mem = await membersOf(lists.map(l => Number(l.id)));
      const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
      const today = localDate(now());
      const allIds = [...new Set([...mem.values()].flat().map(m => m.student_id).filter(id => scope.has(id)))];
      const rep = allIds.length ? await attendanceReport(db, me, { from: today, to: today, studentIds: allIds }) : { students: [], slots: [], rules: undefined };
      const idx = rep.slots.map((_, i) => i);
      const info = new Map(rep.students.map(st => [st.id, dayInfo(st, rep.slots, idx, rep.rules)]));
      return { today, todayHebrew: hebrewDate(today), lists: lists.map(l => {
        const ids = (mem.get(Number(l.id)) ?? []).map(m => m.student_id).filter(id => scope.has(id));
        const infos = ids.map(id => info.get(id)).filter(Boolean);
        return { id: Number(l.id), title: l.title, color: l.color ?? COLORS[Number(l.id) % COLORS.length], count: ids.length, held: infos.some(i => i.held),
          absent: infos.filter(i => i.allDayAbsent).length, full: infos.filter(i => i.held && i.attended === i.held).length, partial: infos.filter(i => i.held && i.attended > 0 && i.attended < i.held).length };
      }) };
    },
    ...sheets.routes,
  };

  function start() {
    const tick = () => runDue().catch(error => console.error('tracking', error.message));
    setTimeout(tick, 20_000).unref?.();
    setInterval(tick, 60_000).unref?.();
    sheets.start();
  }

  return { routes: routesOut, start, runDue, runAlert, saveList, saveAlert, changeMembers, deleteList, getList, sheets, accessOf, visibleLists, listsPayload };
}
