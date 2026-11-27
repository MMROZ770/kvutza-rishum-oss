// סל המחזור. כל מה שנמחק מתיק של תלמיד מגיע לכאן ונשאר עד שאדמין משחזר אותו או מוחק אותו לצמיתות:
// התלמיד עצמו (מחיקה רכה: מוסתר מכל המסכים), מסמך, הערה, שורה בהיסטוריית הסטטוס ותמונה.
// הכלל של הישיבה: אין דרך רגילה למחוק מידע לצמיתות, חוץ מאדמין, ורק מתוך הסל.
// מחיקה לצמיתות של תלמיד מוחקת את כל הפרטים האישיים והקבצים שלו. שורה ריקה (בלי שם ובלי פרטים) נשארת,
// כי יומן הפעולות ויומן הרישומים אינם ניתנים למחיקה ומפנים אליה.
import { audit } from './store.mjs';
import { displayNames } from './store.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
export const BIN_KINDS = { student: 'תלמיד', document: 'מסמך', 'portal-document': 'מסמך מהאזור האישי הישן', note: 'הערה', status: 'שורה בהיסטוריית הסטטוס', photo: 'תמונה' };

/** רישום פריט בסל (בתוך אותה עסקה של המחיקה) */
export async function toBin(q, { kind, refId, studentId = null, label = null, payload = null, bytes = null, mime = null, by = null }) {
  await q.query('INSERT INTO recycle_bin (kind, ref_id, student_id, label, payload, bytes, mime, deleted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [kind, String(refId), studentId, label ? String(label).slice(0, 200) : null, payload == null ? null : JSON.stringify(payload), bytes, mime, by]);
}

const onlyAdmin = me => { if (!me) throw fail(401, 'לא מחובר'); if (me.role !== 'admin') throw fail(403, 'רק אדמין רשאי לפתוח את סל המחזור'); };

/** מחיקת הפרטים האישיים של תלמיד לצמיתות (נשארת שורה ריקה, ראה למעלה) */
async function purgeStudent(q, id) {
  const fams = (await q.query('SELECT family_id FROM student_families WHERE student_id = $1', [id])).rows.map(r => r.family_id);
  await q.query('DELETE FROM student_photos WHERE student_id = $1', [id]);
  await q.query('DELETE FROM document_digests WHERE document_id IN (SELECT id FROM documents WHERE student_id = $1)', [id]);
  await q.query('DELETE FROM documents WHERE student_id = $1', [id]);
  await q.query('DELETE FROM custom_field_values WHERE student_id = $1', [id]);
  await q.query('DELETE FROM student_notes WHERE student_id = $1', [id]);
  await q.query('DELETE FROM smart_device_checks WHERE student_id = $1', [id]);
  await q.query('DELETE FROM smart_devices WHERE student_id = $1', [id]);
  await q.query('DELETE FROM class_members WHERE student_id = $1', [id]);
  await q.query('DELETE FROM user_student_overrides WHERE student_id = $1', [id]);
  await q.query('DELETE FROM student_families WHERE student_id = $1', [id]);
  // האזור האישי: עריכות (עם הטלפונים, הכתובות והתמונות הישנים והחדשים), יומן הפעילות, מי ראה הודעות, הגדרות הסיכום
  // והשליחות, בקשות (עם ההערה של ההורה), חסימות וקישורי "תצוגה כהורה". לטבלאות האלה אין מפתח זר לתלמיד, ולכן נמחקות כאן.
  for (const table of ['portal_edits', 'portal_activity', 'portal_message_seen', 'portal_subscriptions', 'portal_deliveries', 'portal_requests', 'portal_blocks', 'portal_preview_tokens']) {
    await q.query(`DELETE FROM ${table} WHERE student_id = $1`, [id]);
  }
  if (fams.length) await q.query('DELETE FROM families f WHERE f.id = ANY($1) AND NOT EXISTS (SELECT 1 FROM student_families x WHERE x.family_id = f.id)', [fams]);
  await q.query(`UPDATE students SET last_name = 'נמחק', first_name = 'לצמיתות', first_name_full = NULL, nickname = NULL, father_name = NULL, first_name_en = NULL, last_name_en = NULL,
    birth_date = NULL, birth_hebrew = NULL, photo_url = NULL, phone = NULL, phone_alt = NULL, email = NULL, dorm_unit = NULL, dorm_id = NULL, dorm_room = NULL, daata_snapshot = NULL,
    deleted_at = COALESCE(deleted_at, now()), purged_at = now() WHERE id = $1`, [id]);
  // שאר הפריטים של אותו תלמיד שעוד בסל (מסמכים, הערות, תמונה) נמחקו יחד איתו
  await q.query("UPDATE recycle_bin SET purged_at = now(), payload = NULL, bytes = NULL, label = NULL WHERE student_id = $1 AND restored_at IS NULL AND purged_at IS NULL AND kind <> 'student'", [id]);
}

export function binRoutes({ db }) {
  async function item(q, id) {
    const row = (await q.query('SELECT * FROM recycle_bin WHERE id = $1 FOR UPDATE', [Number(id)])).rows[0];
    if (!row) throw fail(404, 'הפריט לא נמצא בסל');
    if (row.restored_at || row.purged_at) throw fail(409, row.restored_at ? 'הפריט כבר שוחזר' : 'הפריט כבר נמחק לצמיתות');
    return row;
  }

  async function restore(q, row, me) {
    if (row.kind === 'student') {
      await q.query('UPDATE students SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND purged_at IS NULL', [row.ref_id]);
    } else if (row.kind === 'document') {
      await q.query('UPDATE documents SET deleted_at = NULL WHERE id = $1', [row.ref_id]);
    } else if (row.kind === 'portal-document') {
      await q.query('UPDATE document_overrides SET deleted_at = NULL WHERE doc_id = $1', [row.ref_id]);   // round 15: back from the old portal's archive
    } else if (row.kind === 'note') {
      await q.query('UPDATE student_notes SET deleted_at = NULL WHERE id = $1', [Number(row.ref_id)]);
    } else if (row.kind === 'status') {
      for (const p of row.payload?.rows ?? []) {
        await q.query('INSERT INTO student_status_periods (student_id, status, starts_on, ends_on, pair_id, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [row.student_id, p.status, p.startsOn, p.endsOn ?? null, p.pairId ?? null, p.reason ?? null, p.createdBy ?? me.id]);
        if (p.status === 'left') await q.query('UPDATE students SET exit_on = $2 WHERE id = $1', [row.student_id, p.startsOn]);
      }
    } else if (row.kind === 'photo') {
      if (!row.bytes) throw fail(409, 'התמונה כבר לא שמורה בסל');
      await q.query(`INSERT INTO student_photos (student_id, mime, bytes, thumb, updated_by) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (student_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, thumb = EXCLUDED.thumb, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [row.student_id, row.mime ?? 'image/jpeg', row.bytes, row.payload?.thumb ? Buffer.from(row.payload.thumb, 'base64') : null, me.id]);
    }
    await q.query('UPDATE recycle_bin SET restored_at = now(), restored_by = $2 WHERE id = $1', [row.id, me.id]);
    await audit(q, { userId: me.id, action: 'bin.restore', entity: row.kind, entityId: row.ref_id, after: { studentId: row.student_id, label: row.label } });
  }

  async function purge(q, row, me) {
    if (row.kind === 'student') await purgeStudent(q, row.ref_id);
    else if (row.kind === 'document') {
      await q.query('DELETE FROM document_digests WHERE document_id = $1', [row.ref_id]);
      await q.query('DELETE FROM documents WHERE id = $1 AND deleted_at IS NOT NULL', [row.ref_id]);
    } else if (row.kind === 'note') await q.query('DELETE FROM student_notes WHERE id = $1 AND deleted_at IS NOT NULL', [Number(row.ref_id)]);
    await q.query('UPDATE recycle_bin SET purged_at = now(), purged_by = $2, payload = NULL, bytes = NULL WHERE id = $1', [row.id, me.id]);
    await audit(q, { userId: me.id, action: 'bin.purge', entity: row.kind, entityId: row.ref_id, after: { studentId: row.student_id } });
  }

  const each = async (me, ids, fn) => {
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(Number).filter(Number.isInteger))].slice(0, 500);
    if (!list.length) throw fail(400, 'לא נבחרו פריטים');
    const results = [];
    for (const id of list) {
      try { await db.tx(async q => fn(q, await item(q, id), me)); results.push({ id, ok: true }); }
      catch (error) { if (!error.status || error.status >= 500) throw error; results.push({ id, ok: false, error: error.message }); }
    }
    return { results, done: results.filter(r => r.ok).length };
  };

  return {
    'GET /api/bin': async ({ me }) => {
      onlyAdmin(me);
      const rows = (await db.query(`SELECT b.id, b.kind, b.ref_id, b.student_id, b.label, b.deleted_at, b.payload, u.display_name AS by_name,
          s.last_name, s.first_name, s.nickname, s.father_name, s.student_no, s.deleted_at IS NOT NULL AS student_deleted, s.purged_at IS NOT NULL AS student_purged,
          y.name AS yeshiva, g.name AS grp, d.mime AS doc_mime, d.size_bytes AS doc_size, d.category AS doc_category
        FROM recycle_bin b LEFT JOIN students s ON s.id = b.student_id LEFT JOIN users u ON u.id = b.deleted_by
        LEFT JOIN yeshivot y ON y.id = s.yeshiva_id LEFT JOIN registration_groups g ON g.id = s.group_id
        LEFT JOIN documents d ON b.kind = 'document' AND d.id = b.ref_id
        WHERE b.restored_at IS NULL AND b.purged_at IS NULL ORDER BY b.deleted_at DESC, b.id DESC LIMIT 2000`)).rows;
      const names = displayNames(rows.filter(r => r.last_name).map(r => ({ id: r.student_id, last_name: r.last_name, first_name: r.first_name, nickname: r.nickname, father_name: r.father_name })));
      return {
        kinds: BIN_KINDS,
        items: rows.map(r => ({
          id: Number(r.id), kind: r.kind, kindLabel: BIN_KINDS[r.kind], refId: r.ref_id, studentId: r.student_id, studentName: names.get(r.student_id) ?? null, studentNo: r.student_no,
          studentDeleted: r.kind !== 'student' && !!r.student_deleted, group: r.grp, yeshiva: r.yeshiva,
          label: r.kind === 'status' ? (r.payload?.rows ?? []).map(p => `${p.label ?? p.status} מ־${iso(p.startsOn)}`).join(' · ') : r.label,
          deletedAt: r.deleted_at, by: r.by_name, mime: r.doc_mime, size: r.doc_size == null ? null : Number(r.doc_size), category: r.doc_category,
        })),
      };
    },
    'POST /api/bin/restore': async ({ me, body }) => { onlyAdmin(me); return each(me, body.ids, restore); },
    // מחיקה לצמיתות: רק אדמין, ורק עם אישור מפורש (המסך מבקש להקליד "מחיקה")
    'POST /api/bin/purge': async ({ me, body }) => {
      onlyAdmin(me);
      if (body.confirm !== true) throw fail(409, 'מחיקה לצמיתות דורשת אישור מפורש');
      return each(me, body.ids, purge);
    },
  };
}
