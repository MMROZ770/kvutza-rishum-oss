// חברותות: לכל סדר רשימת זוגות, עם תווית רשות לכל זוג (גירסא, גאולה ומשיח).
// כל זוג נשמר פעם אחת בלבד (student_a < student_b), ולכן הוא מופיע אצל שני התלמידים בלי עותק ובלי סנכרון:
// תלמיד עם כמה חברותות באותו סדר, וחברותא שלו שלומד רק איתו, הם פשוט כמה שורות. הסרה = ended_at (ההיסטוריה נשארת).
// צפייה: students.view_full, וזוג מוצג אם לפחות אחד משני התלמידים בהיקף של המשתמש. עריכה: students.edit, באותו תנאי.
import { audit } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { localDate } from './schedule.mjs';
import { displayNames } from './store.mjs';
import { loadStudy, visibleStudy, materialsFrom, moveStudy } from './study.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const cleanLabel = v => { const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60); return t || null; };

/** תלמידים (שורה אחת לכל תלמיד), הסדרים הפעילים, ומי עזב */
export async function chavrutaContext(db) {
  const base = await cacheFor(db).base();
  const today = localDate();
  const seen = new Set();
  const rows = base.rows.filter(s => !seen.has(s.id) && seen.add(s.id));
  const left = s => s.status === 'left' || (!!s.exit_on && iso(s.exit_on) <= today);
  const byId = new Map(rows.map(s => [s.id, s]));
  const sedarim = base.config.sedarim.filter(x => x.is_active && !x.is_one_time).sort((a, b) => a.sort_order - b.sort_order);
  return { base, rows, byId, left, sedarim, today };
}

export const mine = (me, s) => !!s && canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.classIds });

/** הזוגות של תלמיד אחד (לכרטיס התלמיד, לבוט ולעוזר), כטקסט קצר לכל סדר */
export async function chavrutasOf(db, studentId) {
  const rows = (await db.query(`SELECT c.id, c.seder_id, c.student_a, c.student_b, c.label FROM chavrutas c
    WHERE c.ended_at IS NULL AND (c.student_a = $1 OR c.student_b = $1) ORDER BY c.seder_id, c.id`, [studentId])).rows;
  return rows.map(r => ({ id: Number(r.id), sederId: r.seder_id, partnerId: r.student_a === studentId ? r.student_b : r.student_a, label: r.label }));
}

/** הזוגות שהמשתמש רשאי לראות (זוג מוצג אם לפחות אחד משני התלמידים בהיקף שלו) */
export async function chavrutaList(db, me, { history = false, studentId = null, sederId = null } = {}) {
  const ctx = await chavrutaContext(db);
  const args = [];
  let where = history ? 'true' : 'c.ended_at IS NULL';
  if (studentId) { args.push(studentId); where += ` AND (c.student_a = $${args.length} OR c.student_b = $${args.length})`; }
  if (sederId) { args.push(sederId); where += ` AND c.seder_id = $${args.length}`; }
  const rows = (await db.query(`SELECT c.*, u.display_name AS by_name FROM chavrutas c LEFT JOIN users u ON u.id = c.created_by WHERE ${where} ORDER BY c.id`, args)).rows;
  const pairs = [];
  for (const r of rows) {
    const a = ctx.byId.get(r.student_a), b = ctx.byId.get(r.student_b);
    // round 22: the Google Play reviewer account sees a pair only when both are in its test group (src/play-reviewer.mjs)
    if (!a || !b || !(me?.reviewer ? mine(me, a) && mine(me, b) : mine(me, a) || mine(me, b))) continue;
    // round 22: a pair with a test group's student is left out of the list, and shown on that student's own card (src/test-groups.mjs)
    if (!me?.reviewer && (a.group_is_test || b.group_is_test) && studentId !== a.id && studentId !== b.id) continue;
    const gone = ctx.left(a) || ctx.left(b);
    if (!history && gone) continue;                      // תלמיד שעזב: הזוג נשמר בהיסטוריה, ומוסתר כברירת מחדל
    pairs.push({ id: Number(r.id), sederId: r.seder_id, a: r.student_a, b: r.student_b, label: r.label ?? null, at: r.created_at, by: me?.reviewer ? null : r.by_name ?? null,
      ended: r.ended_at ?? null, left: gone || undefined });
  }
  return { ctx, pairs };
}

export function chavrutaRoutes({ db }) {
  const list = (me, opts) => chavrutaList(db, me, opts);
  return {
    /**
     * רשימת החברותות. history=1: גם זוגות שהסתיימו ותלמידים שעזבו. student / seder: רק של תלמיד או סדר אחד.
     * people: כל התלמידים שלא עזבו (שם בלבד, לבחירת חברותא גם מקבוצה אחרת) ומי שמופיע בזוגות.
     */
    'GET /api/chavrutas': async ({ me, url }) => {
      need(me, 'students.view_full');
      const p = url.searchParams;
      const { ctx, pairs } = await list(me, { history: p.get('history') === '1', studentId: p.get('student') || null, sederId: p.get('seder') || null });
      const names = displayNames(ctx.rows);
      const used = new Set(pairs.flatMap(x => [x.a, x.b]));
      // round 22: the reviewer account picks from nobody outside its test group (everyone else: every student, to pair across groups)
      const people = ctx.rows.filter(s => (used.has(s.id) || !ctx.left(s)) && (!me.reviewer || mine(me, s)) && (me.reviewer || used.has(s.id) || !s.group_is_test)).map(s => {
        const o = { id: s.id, name: names.get(s.id), lastName: s.last_name, firstName: s.first_name, group: s.group_name ?? null, groupId: s.group_id ?? null };
        if (s.first_name_full) o.firstNameFull = s.first_name_full;
        if (s.nickname) o.nickname = s.nickname;
        if (s.first_name_en) o.firstNameEn = s.first_name_en;
        if (s.last_name_en) o.lastNameEn = s.last_name_en;
        if (s.photo_v != null) o.photoV = Number(s.photo_v);
        if (ctx.left(s)) o.left = true;
        if (mine(me, s)) o.mine = true;
        return o;
      });
      // חומר הלימוד (סבב 11): של הזוגות שמוצגים, והחומר האישי של התלמידים שבהיקף
      const all = await loadStudy(db, { history: p.get('history') === '1' });
      const study = visibleStudy(ctx, pairs, all, me, { history: p.get('history') === '1', studentId: p.get('student') || null, sederId: p.get('seder') || null });
      return { today: ctx.today, sedarim: ctx.sedarim.map(x => ({ id: x.id, name: x.name, shortName: x.short_name ?? x.name })), pairs, people, study, materials: materialsFrom(all), canEdit: can(me, 'students.edit') };
    },

    /**
     * הוספה או עדכון של זוג. בלי id: זוג חדש (ואם הזוג כבר קיים באותו סדר, מתעדכנת התווית בלבד: אין שני עותקים).
     * עם id: שינוי התווית במקום; שינוי של הסדר או של אחד התלמידים סוגר את הזוג הישן ופותח חדש (כדי שההיסטוריה תישאר נכונה).
     */
    'POST /api/chavrutas/save': async ({ me, body }) => {
      need(me, 'students.edit');
      const ctx = await chavrutaContext(db);
      const sederId = String(body.sederId ?? '');
      if (!ctx.sedarim.some(x => x.id === sederId)) throw fail(400, 'סדר לא תקין');
      const x = String(body.studentId ?? ''), y = String(body.partnerId ?? '');
      if (!x || !y) throw fail(400, 'חסר תלמיד');
      if (x === y) throw fail(400, 'תלמיד לא יכול להיות החברותא של עצמו');
      const sx = ctx.byId.get(x), sy = ctx.byId.get(y);
      if (!sx || !sy) throw fail(404, 'התלמיד לא נמצא');
      if (!mine(me, sx) && !mine(me, sy)) throw fail(403, 'אף אחד משני התלמידים אינו בהיקף שלך');
      const [a, b] = x < y ? [x, y] : [y, x];
      const label = cleanLabel(body.label);
      const id = body.id == null || body.id === '' ? null : Number(body.id);
      try {
        return await db.tx(async q => {
          await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`chavruta|${sederId}|${a}|${b}`]);
          let moved = null;                                  // זוג ישן שנסגר בעריכה: חומר הלימוד שלו עובר לזוג החדש (סבב 11)
          const follow = async newId => { if (moved) await moveStudy(q, me, moved, { id: newId, seder_id: sederId }); };
          if (id) {
            const cur = (await q.query('SELECT * FROM chavrutas WHERE id = $1 AND ended_at IS NULL', [id])).rows[0];
            if (!cur) throw fail(404, 'החברותא לא נמצאה (אולי כבר הוסרה)');
            if (!mine(me, ctx.byId.get(cur.student_a)) && !mine(me, ctx.byId.get(cur.student_b))) throw fail(403, 'אין הרשאה לחברותא הזו');
            if (cur.seder_id === sederId && cur.student_a === a && cur.student_b === b) {
              await q.query('UPDATE chavrutas SET label = $2, updated_by = $3, updated_at = now() WHERE id = $1', [id, label, me.id]);
              await audit(q, { userId: me.id, action: 'chavruta.update', entity: 'chavruta', entityId: String(id), before: { label: cur.label }, after: { label } });
              return { ok: true, id };
            }
            await q.query('UPDATE chavrutas SET ended_at = now(), ended_by = $2 WHERE id = $1', [id, me.id]);
            await audit(q, { userId: me.id, action: 'chavruta.remove', entity: 'chavruta', entityId: String(id), before: { sederId: cur.seder_id, a: cur.student_a, b: cur.student_b, label: cur.label } });
            moved = cur;
          }
          if (ctx.left(sx) || ctx.left(sy)) throw fail(400, `${ctx.left(sx) ? 'התלמיד' : 'החברותא'} כבר לא לומד בישיבה`);
          const existing = (await q.query('SELECT id, label FROM chavrutas WHERE seder_id = $1 AND student_a = $2 AND student_b = $3 AND ended_at IS NULL', [sederId, a, b])).rows[0];
          if (existing) {
            if ('label' in body && existing.label !== label) {
              await q.query('UPDATE chavrutas SET label = $2, updated_by = $3, updated_at = now() WHERE id = $1', [existing.id, label, me.id]);
              await audit(q, { userId: me.id, action: 'chavruta.update', entity: 'chavruta', entityId: String(existing.id), before: { label: existing.label }, after: { label } });
            }
            await follow(Number(existing.id));
            return { ok: true, id: Number(existing.id), existed: true };
          }
          const row = (await q.query('INSERT INTO chavrutas (seder_id, student_a, student_b, label, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING id', [sederId, a, b, label, me.id])).rows[0];
          await audit(q, { userId: me.id, action: 'chavruta.add', entity: 'chavruta', entityId: String(row.id), after: { sederId, a, b, label } });
          await follow(Number(row.id));
          return { ok: true, id: Number(row.id) };
        });
      } catch (error) {
        if (error.code === '23505') throw fail(409, 'הזוג הזה כבר רשום בסדר הזה');
        throw error;
      }
    },

    /** הסרת זוג (לפי id, או לפי סדר ושני התלמידים). הזוג נשאר בהיסטוריה. */
    'POST /api/chavrutas/remove': async ({ me, body }) => {
      need(me, 'students.edit');
      const ctx = await chavrutaContext(db);
      let row;
      if (body.id != null && body.id !== '') row = (await db.query('SELECT * FROM chavrutas WHERE id = $1', [Number(body.id)])).rows[0];
      else {
        const x = String(body.studentId ?? ''), y = String(body.partnerId ?? '');
        const [a, b] = x < y ? [x, y] : [y, x];
        row = (await db.query('SELECT * FROM chavrutas WHERE seder_id = $1 AND student_a = $2 AND student_b = $3 AND ended_at IS NULL', [String(body.sederId ?? ''), a, b])).rows[0];
      }
      if (!row) throw fail(404, 'החברותא לא נמצאה');
      if (!mine(me, ctx.byId.get(row.student_a)) && !mine(me, ctx.byId.get(row.student_b))) throw fail(403, 'אין הרשאה לחברותא הזו');
      if (row.ended_at) return { ok: true, already: true };
      await db.tx(async q => {
        await q.query('UPDATE chavrutas SET ended_at = now(), ended_by = $2 WHERE id = $1 AND ended_at IS NULL', [row.id, me.id]);
        await audit(q, { userId: me.id, action: 'chavruta.remove', entity: 'chavruta', entityId: String(row.id), before: { sederId: row.seder_id, a: row.student_a, b: row.student_b, label: row.label } });
        await moveStudy(q, me, row, null);
      });
      return { ok: true };
    },
  };
}
