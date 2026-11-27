// חומר לימוד לכל סדר (סבב 11). רשומה שייכת לזוג חברותא (ומופיעה אצל שניהם) או לתלמיד אחד; ראו db/migrations/032_study.sql.
// צפייה: students.view_full, כמו החברותות: חומר של זוג מוצג כשהזוג מוצג, חומר אישי כשהתלמיד בהיקף. עריכה: students.edit, באותו תנאי.
// שם אחיד: מה שנכתב מנוקה (cleanMaterial), ואם כבר יש חומר עם אותו מפתח (materialKey) נשמר הכתיב הקיים, כדי שהשמות יישארו אחידים.
// כל שינוי נרשם ביומן (study.add / study.update / study.remove / study.rename), עם המקור (צוות, טופס, חיבור, העוזר).
import { audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { chavrutaContext, chavrutaList, mine } from './chavrutas.mjs';
import { cleanMaterial, materialKey, materialNames, studyOf, DETAIL_MAX, SOURCES } from '../public/study-core.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };

const shape = r => ({ id: Number(r.id), sederId: r.seder_id, studentId: r.student_id ?? null, chavrutaId: r.chavruta_id == null ? null : Number(r.chavruta_id),
  material: r.material, detail: r.detail ?? null, sort: Number(r.sort ?? 0), source: r.source, at: r.updated_at ?? r.created_at, ended: r.ended_at ?? null });

/** כל הרשומות (הפעילות, או גם שהסתיימו) */
export async function loadStudy(db, { history = false } = {}) {
  const rows = (await db.query(`SELECT * FROM study_items ${history ? '' : 'WHERE ended_at IS NULL'} ORDER BY seder_id, sort, id`)).rows;
  return rows.map(shape);
}

/** הרשומות שהמשתמש רשאי לראות: של הזוגות שמוצגים לו, והאישיות של תלמידים בהיקף שלו */
export function visibleStudy(ctx, pairs, items, me, { history = false, studentId = null, sederId = null } = {}) {
  const pairIds = new Set(pairs.map(p => p.id));
  return items.filter(x => {
    if (sederId && x.sederId !== sederId) return false;
    if (!x.studentId) return pairIds.has(x.chavrutaId);
    if (studentId && x.studentId !== studentId) return false;
    const s = ctx.byId.get(x.studentId);
    return !!s && mine(me, s) && (history || !ctx.left(s));
  });
}

/** השמות האחידים לבחירה (שם בלבד ומספר רשומות, בלי מי לומד) */
export const materialsFrom = items => materialNames(items).map(({ name, count }) => ({ name, count }));

/**
 * כשזוג נסגר: החומר המשותף שלו עובר לזוג החדש (עריכה באותו סדר), או מסתיים איתו (הסרה, או מעבר לסדר אחר).
 * חומר אישי "עם החברותא הזו" נשאר אצל התלמיד כחומר אישי אם הוא לא בזוג החדש.
 */
export async function moveStudy(q, me, oldPair, newPair) {
  const oldId = Number(oldPair.id);
  if (newPair && newPair.seder_id === oldPair.seder_id) {
    const keep = [newPair.student_a, newPair.student_b].filter(Boolean);
    await q.query(`UPDATE study_items SET chavruta_id = $2, updated_by = $3, updated_at = now()
      WHERE chavruta_id = $1 AND ended_at IS NULL AND (student_id IS NULL OR student_id = ANY($4::text[]))`, [oldId, Number(newPair.id), me.id, keep]);
  } else {
    await q.query('UPDATE study_items SET ended_at = now(), ended_by = $2 WHERE chavruta_id = $1 AND student_id IS NULL AND ended_at IS NULL', [oldId, me.id]);
  }
  await q.query('UPDATE study_items SET chavruta_id = NULL, updated_by = $2, updated_at = now() WHERE chavruta_id = $1 AND student_id IS NOT NULL AND ended_at IS NULL', [oldId, me.id]);
}

/**
 * לכל תלמיד: הסדרים והחומרים שלו כפי שהוא רואה אותם (בלי בדיקת היקף; לסינון המתקדם, שמסנן ממילא רק תלמידים בהיקף).
 * @returns {Promise<Map<string, { sederId: string, key: string, material: string }[]>>}
 */
export async function studyByStudent(db) {
  const items = await loadStudy(db);
  if (!items.length) return new Map();
  const pairs = (await db.query('SELECT id, seder_id, student_a, student_b FROM chavrutas WHERE ended_at IS NULL')).rows
    .map(r => ({ id: Number(r.id), sederId: r.seder_id, a: r.student_a, b: r.student_b }));
  const data = { pairs, study: items };
  const ids = new Set(items.filter(x => x.studentId).map(x => x.studentId));
  const withStudy = new Set(items.filter(x => !x.studentId).map(x => x.chavrutaId));
  for (const p of pairs) if (withStudy.has(p.id)) { ids.add(p.a); ids.add(p.b); }
  const sedarim = [...new Set(items.map(x => x.sederId))];
  const out = new Map();
  for (const id of ids) {
    const list = [];
    for (const sid of sedarim) for (const e of studyOf(data, id, sid)) list.push({ sederId: sid, key: materialKey(e.item.material), material: e.item.material });
    if (list.length) out.set(id, list);
  }
  return out;
}

/** הערכים לשדה "חומר לימוד" בסינון המתקדם: "כל סדר" לכל חומר, ו"סדר: חומר" לכל צירוף שקיים */
export async function studyLookups(db, sedarim) {
  const items = await loadStudy(db);
  const names = materialNames(items);
  const short = new Map(sedarim.map(s => [s.id, s.short_name ?? s.shortName ?? s.name]));
  const order = new Map(sedarim.map((s, i) => [s.id, i]));
  const combos = new Map();                       // מפתח → הסדרים שבהם הוא נלמד
  for (const x of items) { const k = materialKey(x.material); if (!combos.has(k)) combos.set(k, new Set()); combos.get(k).add(x.sederId); }
  const out = [];
  for (const n of names) {
    out.push({ id: `*|${n.key}`, name: n.name });
    const here = [...(combos.get(n.key) ?? [])].filter(sid => short.has(sid)).sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
    for (const sid of here) out.push({ id: `${sid}|${n.key}`, name: `${short.get(sid)}: ${n.name}` });
  }
  return out;
}

export function studyRoutes({ db }) {
  /** הכתיב הקיים לאותו מפתח (הנפוץ ביותר), כדי שהשמות יישארו אחידים */
  async function canonical(q, material) {
    const key = materialKey(material);
    const rows = (await q.query('SELECT material, count(*)::int AS n FROM study_items WHERE ended_at IS NULL GROUP BY material')).rows;
    const same = rows.filter(r => materialKey(r.material) === key).sort((a, b) => b.n - a.n);
    return same[0]?.material ?? material;
  }
  const allowedOn = (me, ctx, row) => {
    if (row.student_id) return mine(me, ctx.byId.get(row.student_id));
    return false;
  };
  async function pairOf(q, id) {
    return (await q.query('SELECT * FROM chavrutas WHERE id = $1 AND ended_at IS NULL', [Number(id)])).rows[0] ?? null;
  }
  async function canTouch(q, me, ctx, row) {
    if (allowedOn(me, ctx, row)) return true;
    if (!row.chavruta_id) return false;
    const p = (await q.query('SELECT student_a, student_b FROM chavrutas WHERE id = $1', [row.chavruta_id])).rows[0];
    return !!p && (mine(me, ctx.byId.get(p.student_a)) || mine(me, ctx.byId.get(p.student_b)));
  }

  return {
    /**
     * חומר הלימוד כפי שכל תלמיד רואה אותו: שורה לכל תלמיד, סדר וחומר. student / seder: רק של תלמיד או סדר אחד.
     * material: רק חומר שמכיל את הטקסט (גם בלי גרשיים). materials: השמות האחידים עם מספר הרשומות.
     */
    'GET /api/study': async ({ me, url }) => {
      need(me, 'students.view_full');
      const p = url.searchParams;
      const studentId = p.get('student') || null, sederId = p.get('seder') || null;
      const { ctx, pairs } = await chavrutaList(db, me, { studentId, sederId });
      const all = await loadStudy(db);
      const study = visibleStudy(ctx, pairs, all, me, { studentId, sederId });
      const data = { pairs, study };
      const names = displayNames(ctx.rows);
      const want = p.get('material') ? materialKey(p.get('material')) : '';
      const sedarim = ctx.sedarim.filter(s => !sederId || s.id === sederId);
      // round 22: a test group's students only on their own card (src/test-groups.mjs)
      const students = ctx.rows.filter(s => (!studentId || s.id === studentId) && mine(me, s) && !ctx.left(s) && (!s.group_is_test || me.reviewer || s.id === studentId));
      const rows = [];
      for (const s of students) for (const sd of sedarim) for (const e of studyOf(data, s.id, sd.id)) {
        if (want && !materialKey(e.item.material).includes(want)) continue;
        rows.push({ id: e.item.id, studentId: s.id, student: names.get(s.id), sederId: sd.id, seder: sd.name, material: e.item.material, detail: e.item.detail ?? undefined,
          shared: e.shared || undefined, chavrutaId: e.pair?.id ?? undefined, partnerId: e.partnerId ?? undefined, partner: e.partnerId ? names.get(e.partnerId) : undefined, source: e.item.source });
      }
      return { sedarim: ctx.sedarim.map(x => ({ id: x.id, name: x.name, shortName: x.short_name ?? x.name })), rows, materials: materialsFrom(all) };
    },

    /**
     * הוספה או עדכון של רשומה.
     * chavrutaId: מחובר לזוג (הזוג חייב להיות פעיל, באותו סדר, ולכלול את התלמיד). בלי onlyForStudent: חומר של הזוג (מופיע אצל שניהם);
     * עם onlyForStudent: חומר אישי שלו עם החברותא הזו. בלי chavrutaId: חומר אישי.
     * בלי id: רשומה חדשה (אותו חומר לאותו בעלים באותו סדר לא נרשם פעמיים: רק הפירוט מתעדכן). עם id: עדכון במקום.
     */
    'POST /api/study/save': async ({ me, body }) => {
      need(me, 'students.edit');
      const ctx = await chavrutaContext(db);
      const sederId = String(body.sederId ?? '');
      if (!ctx.sedarim.some(x => x.id === sederId)) throw fail(400, 'סדר לא תקין');
      const studentId = String(body.studentId ?? '');
      const s = ctx.byId.get(studentId);
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      let material = cleanMaterial(body.material);
      if (!material) throw fail(400, 'חסר חומר הלימוד');
      const detail = cleanMaterial(body.detail, DETAIL_MAX) || null;
      const source = SOURCES.includes(body.source) && body.source !== 'portal' ? body.source : 'staff';
      const id = body.id == null || body.id === '' ? null : Number(body.id);
      return db.tx(async q => {
        let pair = null;
        if (body.chavrutaId != null && body.chavrutaId !== '') {
          pair = await pairOf(q, body.chavrutaId);
          if (!pair || pair.seder_id !== sederId || (pair.student_a !== studentId && pair.student_b !== studentId)) throw fail(400, 'החברותא לא נמצאה בסדר הזה');
        }
        const shared = !!pair && body.onlyForStudent !== true;
        const inScope = shared ? mine(me, ctx.byId.get(pair.student_a)) || mine(me, ctx.byId.get(pair.student_b)) : mine(me, s);
        if (!inScope) throw fail(403, 'התלמיד אינו בהיקף שלך');
        if (ctx.left(s)) throw fail(400, 'התלמיד כבר לא לומד בישיבה');
        material = await canonical(q, material);
        const owner = { student_id: shared ? null : studentId, chavruta_id: pair ? Number(pair.id) : null };
        await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`study|${sederId}|${owner.student_id ?? ''}|${owner.chavruta_id ?? ''}`]);
        if (id) {
          const cur = (await q.query('SELECT * FROM study_items WHERE id = $1 AND ended_at IS NULL', [id])).rows[0];
          if (!cur) throw fail(404, 'הרשומה לא נמצאה (אולי כבר הוסרה)');
          if (cur.seder_id !== sederId) throw fail(400, 'אי אפשר להעביר חומר לסדר אחר. מוסיפים אותו בסדר החדש.');
          if (!(await canTouch(q, me, ctx, cur))) throw fail(403, 'אין הרשאה לרשומה הזו');
          const sort = Number.isFinite(Number(body.sort)) && body.sort !== null && body.sort !== '' ? Math.round(Number(body.sort)) : Number(cur.sort);
          await q.query(`UPDATE study_items SET material = $2, detail = $3, student_id = $4, chavruta_id = $5, sort = $6, source = $7, updated_by = $8, updated_at = now() WHERE id = $1`,
            [id, material, detail, owner.student_id, owner.chavruta_id, sort, source, me.id]);
          await audit(q, { userId: me.id, action: 'study.update', entity: 'study', entityId: String(id),
            before: { material: cur.material, detail: cur.detail, studentId: cur.student_id, chavrutaId: cur.chavruta_id }, after: { material, detail, ...owner, source } });
          return { ok: true, id, material };
        }
        const same = (await q.query(`SELECT * FROM study_items WHERE seder_id = $1 AND student_id IS NOT DISTINCT FROM $2 AND chavruta_id IS NOT DISTINCT FROM $3::bigint AND ended_at IS NULL`,
          [sederId, owner.student_id, owner.chavruta_id])).rows;
        const dup = same.find(r => materialKey(r.material) === materialKey(material));
        if (dup) {
          if ('detail' in body && (dup.detail ?? null) !== detail) {
            await q.query('UPDATE study_items SET detail = $2, updated_by = $3, updated_at = now() WHERE id = $1', [dup.id, detail, me.id]);
            await audit(q, { userId: me.id, action: 'study.update', entity: 'study', entityId: String(dup.id), before: { detail: dup.detail }, after: { detail, source } });
          }
          return { ok: true, id: Number(dup.id), material: dup.material, existed: true };
        }
        const sort = same.reduce((m, r) => Math.max(m, Number(r.sort) + 1), 0);
        const row = (await q.query(`INSERT INTO study_items (seder_id, student_id, chavruta_id, material, detail, sort, source, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
          [sederId, owner.student_id, owner.chavruta_id, material, detail, sort, source, me.id])).rows[0];
        await audit(q, { userId: me.id, action: 'study.add', entity: 'study', entityId: String(row.id), after: { sederId, ...owner, forStudent: studentId, material, detail, source } });
        return { ok: true, id: Number(row.id), material };
      });
    },

    /** הסרת רשומה. היא נשארת בהיסטוריה. */
    'POST /api/study/remove': async ({ me, body }) => {
      need(me, 'students.edit');
      const ctx = await chavrutaContext(db);
      const row = (await db.query('SELECT * FROM study_items WHERE id = $1', [Number(body.id)])).rows[0];
      if (!row) throw fail(404, 'הרשומה לא נמצאה');
      if (!(await canTouch(db, me, ctx, row))) throw fail(403, 'אין הרשאה לרשומה הזו');
      if (row.ended_at) return { ok: true, already: true };
      await db.tx(async q => {
        await q.query('UPDATE study_items SET ended_at = now(), ended_by = $2 WHERE id = $1 AND ended_at IS NULL', [row.id, me.id]);
        await audit(q, { userId: me.id, action: 'study.remove', entity: 'study', entityId: String(row.id),
          before: { sederId: row.seder_id, studentId: row.student_id, chavrutaId: row.chavruta_id, material: row.material, detail: row.detail } });
      });
      return { ok: true };
    },

    /**
     * איחוד שמות: כל הרשומות עם החומר from (לפי מפתח, גם בכתיב אחר) מקבלות את השם to. רק רשומות שבהיקף של המשתמש.
     * sederId: רק בסדר אחד.
     */
    'POST /api/study/rename': async ({ me, body }) => {
      need(me, 'students.edit');
      const ctx = await chavrutaContext(db);
      const fromKey = materialKey(body.from);
      const to = cleanMaterial(body.to);
      if (!fromKey) throw fail(400, 'חסר השם הקיים');
      if (!to) throw fail(400, 'חסר השם החדש');
      const sederId = body.sederId ? String(body.sederId) : null;
      const rows = (await db.query('SELECT * FROM study_items WHERE ended_at IS NULL')).rows.filter(r => materialKey(r.material) === fromKey && (!sederId || r.seder_id === sederId));
      const ids = [];
      for (const r of rows) if (r.material !== to && await canTouch(db, me, ctx, r)) ids.push(Number(r.id));
      if (!ids.length) return { ok: true, count: 0 };
      await db.tx(async q => {
        await q.query('UPDATE study_items SET material = $2, updated_by = $3, updated_at = now() WHERE id = ANY($1::bigint[])', [ids, to, me.id]);
        await audit(q, { userId: me.id, action: 'study.rename', entity: 'study', entityId: null, before: { material: String(body.from ?? '').slice(0, 80), sederId }, after: { material: to, count: ids.length } });
      });
      return { ok: true, count: ids.length };
    },
  };
}
