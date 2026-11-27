// תצוגות שמורות: הסינון (גם המתקדם) והמיון של מסך, בשם. לכל משתמש משלו, ומי שמורשה לקבוע ברירות מחדל יכול לשתף תצוגה עם כולם.
import { audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { normalizeFilter, flatRules, describeFilter } from '../public/filter-core.mjs';
import { matchStudents } from './filters.mjs';
import { studentsInScope } from './staff.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const SCREEN = /^[a-z][a-z0-9-]{0,30}$/;
const PATHS = { students: '/students', attendance: '/attendance', messages: '/sms', approvals: '/approvals', smart: '/smart' };

/** state מהדפדפן: הכתובת של המסך (search), הסינון המתקדם ומה שהמסך שומר בעצמו */
function cleanState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const search = typeof s.search === 'string' && (s.search === '' || s.search.startsWith('?')) ? s.search.slice(0, 4000) : '';
  const filter = normalizeFilter(s.filter);
  const extra = s.extra && typeof s.extra === 'object' ? s.extra : null;
  const out = { search };
  if (filter) out.filter = filter;
  if (extra) out.extra = extra;
  if (JSON.stringify(out).length > 30_000) throw fail(413, 'התצוגה גדולה מדי');
  return out;
}

export function viewLink(v) {
  return `${PATHS[v.screen] ?? `/${v.screen}`}${v.state?.search ?? ''}`;
}

export function savedViewRoutes({ db }) {
  const shape = (v, me) => ({ id: Number(v.id), screen: v.screen, name: v.name, state: v.state, shared: v.shared, mine: v.user_id === me.id, owner: v.owner_name ?? null,
    canEdit: v.user_id === me.id || (v.shared && can(me, 'ui.defaults')), link: viewLink(v), filterText: v.state?.filter ? describeFilter(v.state.filter) : null });

  const listFor = async (me, screen = null) => (await db.query(`SELECT v.*, u.display_name AS owner_name FROM saved_views v LEFT JOIN users u ON u.id = v.user_id
    WHERE (v.user_id = $1 OR v.shared) ${screen ? 'AND v.screen = $2' : ''} ORDER BY v.shared, lower(v.name)`, screen ? [me.id, screen] : [me.id])).rows.map(v => shape(v, me));

  const routes = {
    'GET /api/views': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const screen = url.searchParams.get('screen');
      if (screen && !SCREEN.test(screen)) throw fail(400, 'מסך לא מוכר');
      return { views: await listFor(me, screen), canShare: can(me, 'ui.defaults') };
    },
    'POST /api/views': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!name) throw fail(400, 'צריך לתת שם לתצוגה');
      const id = body.id != null ? Number(body.id) : null;
      const prev = id ? (await db.query('SELECT * FROM saved_views WHERE id = $1', [id])).rows[0] : null;
      if (id && !prev) throw fail(404, 'התצוגה לא נמצאה');
      if (prev && prev.user_id !== me.id && !(prev.shared && can(me, 'ui.defaults'))) throw fail(403, 'אין הרשאה לשנות את התצוגה הזו');
      const screen = prev?.screen ?? String(body.screen ?? '');
      if (!SCREEN.test(screen)) throw fail(400, 'מסך לא מוכר');
      const shared = body.shared !== undefined ? body.shared === true : !!prev?.shared;
      if (shared && !prev?.shared && !can(me, 'ui.defaults')) throw fail(403, 'רק מי שמורשה לקבוע ברירות מחדל לכולם יכול לשתף תצוגה');
      if (!shared && prev?.shared && prev.user_id !== me.id && !can(me, 'ui.defaults')) throw fail(403, 'אין הרשאה');
      const state = body.state !== undefined || !prev ? cleanState(body.state) : prev.state;
      if (state.filter && !can(me, 'smart.view') && flatRules(state.filter).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      let vid = id;
      if (prev) await db.query('UPDATE saved_views SET name = $2, state = $3, shared = $4, updated_at = now() WHERE id = $1', [id, name, JSON.stringify(state), shared]);
      else {
        const count = (await db.query('SELECT count(*)::int AS n FROM saved_views WHERE user_id = $1', [me.id])).rows[0].n;
        if (count >= 200) throw fail(400, 'הגעת למספר המרבי של תצוגות שמורות');
        vid = Number((await db.query('INSERT INTO saved_views (user_id, screen, name, state, shared) VALUES ($1,$2,$3,$4,$5) RETURNING id', [me.id, screen, name, JSON.stringify(state), shared])).rows[0].id);
      }
      await audit(db, { userId: me.id, action: prev ? 'view.update' : 'view.create', entity: 'saved_view', entityId: String(vid), after: { screen, name, shared } });
      return { ok: true, id: vid };
    },
    'POST /api/views/delete': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const v = (await db.query('SELECT * FROM saved_views WHERE id = $1', [Number(body.id)])).rows[0];
      if (!v) return { ok: true };
      if (v.user_id !== me.id && !(v.shared && can(me, 'ui.defaults'))) throw fail(403, 'אין הרשאה למחוק את התצוגה הזו');
      await db.query('DELETE FROM saved_views WHERE id = $1', [v.id]);
      await audit(db, { userId: me.id, action: 'view.delete', entity: 'saved_view', entityId: String(v.id), before: { screen: v.screen, name: v.name, shared: v.shared } });
      return { ok: true };
    },
    /** התלמידים שמתאימים לסינון המתקדם של תצוגה שמורה (לעוזר ול־MCP) */
    'GET /api/views/students': async ({ me, url }) => {
      if (!me || !can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      const v = (await db.query('SELECT * FROM saved_views WHERE id = $1 AND (user_id = $2 OR shared)', [Number(url.searchParams.get('id')), me.id])).rows[0];
      if (!v) throw fail(404, 'התצוגה לא נמצאה');
      if (!v.state?.filter) return { view: shape(v, me), students: null, note: 'בתצוגה הזו אין סינון מתקדם; הסינון שלה נמצא בכתובת המסך' };
      if (!can(me, 'smart.view') && flatRules(v.state.filter).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      const students = await studentsInScope(db, me);
      const ids = await matchStudents(db, me, v.state.filter, { students }) ?? new Set();
      const names = displayNames(students);
      const byId = new Map(students.map(s => [s.id, s]));
      return { view: shape(v, me), count: ids.size, students: [...ids].slice(0, 500).map(id => ({ id, name: names.get(id), group: byId.get(id)?.group_name ?? null })) };
    },
  };
  return { routes, listFor };
}
