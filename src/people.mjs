// פרטי תלמידים ומשפחות (עם בדיקת פורמט), תמונות, פנימיות, רשימות לבחירה והעדפות תצוגה.
import { audit, getSetting } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { studentInScope } from './staff.mjs';
import { usPhone, intlPhone, validEmail } from './phones.mjs';
import { newId } from './security.mjs';
import { toBin } from './recycle-bin.mjs';
import { parseHebrewBirth } from './student-fields.mjs';   // (student-fields reads HEBREW_MONTHS from here, only inside functions)

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

export const KVUTZA_YEARS = ['תשפ״ג', 'תשפ״ד', 'תשפ״ה', 'תשפ״ו', 'תשפ״ז', 'תשפ״ח', 'תשפ״ט'];
export const HEBREW_MONTHS = ['תשרי', 'חשוון', 'כסלו', 'טבת', 'שבט', 'אדר', 'אדר א׳', 'אדר ב׳', 'ניסן', 'אייר', 'סיוון', 'תמוז', 'אב', 'אלול'];
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * תאריך לידה עברי, כפי שנבחר ידנית: "יום|חודש|שנה" (למשל "23|כסלו|5766"). לא מחושב מהתאריך הלועזי.
 * The same reading as a new student, the import and the assistant (parseHebrewBirth): every spelling of the month is taken
 * ("מרחשון", "חשון", "חשוון", "מרחשוון", "אדר א"), also "כ״ג כסלו תשס״ו". It is stored as in HEBREW_MONTHS, and written
 * "מרחשון" wherever it is shown (public/hebrew.mjs, hebrewMonthName).
 */
function hebrewBirth(v) {
  const out = parseHebrewBirth(v);
  if (!out) throw fail(400, 'תאריך לידה עברי לא תקין');
  return out;
}

function dataUrlBytes(dataUrl, maxBytes) {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl ?? ''));
  if (!m) throw fail(400, 'קובץ לא תקין');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw fail(413, 'הקובץ גדול מדי');
  return { mime: m[1].toLowerCase(), bytes };
}

export function peopleRoutes({ db }) {
  const studentFor = async (me, id, permission = 'students.edit') => {
    need(me, permission);
    const s = await studentInScope(db, me, id);
    if (!s) throw fail(404, 'התלמיד לא נמצא');
    return s;
  };

  return {
    // ===== רשימות לבחירה בטפסים =====
    'GET /api/lookups': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const [groups, yeshivot, dorms, classes, sedarim] = await Promise.all([
        db.query('SELECT id, name, is_test FROM registration_groups ORDER BY sort_order'),
        db.query('SELECT id, name FROM yeshivot ORDER BY sort_order, name'),
        db.query('SELECT id, name, is_active FROM dorms ORDER BY sort_order, name'),
        db.query('SELECT id, name FROM classes WHERE is_active ORDER BY name'),
        db.query('SELECT id, name, short_name FROM sedarim WHERE is_active ORDER BY sort_order'),
      ]);
      // round 22: the Google Play reviewer account sees only its own group, and no class (their names carry the staff's names)
      const own = me.reviewer ? g => me.scopes.groups.has(g.id) : () => true;
      // round 22: a test group stays in the forms (a student can be moved into it), marked isTest (src/test-groups.mjs)
      return { groups: groups.rows.filter(own).map(g => ({ id: g.id, name: g.name, ...(g.is_test && !me.reviewer ? { isTest: true } : {}) })), yeshivot: yeshivot.rows, dorms: dorms.rows, classes: me.reviewer ? [] : classes.rows, sedarim: sedarim.rows,
        kvutzaYears: KVUTZA_YEARS, hebrewMonths: HEBREW_MONTHS, parentSmsEnabled: (await getSetting(db, 'parent_sms_enabled', false)) === true };
    },

    // ===== עריכת פרטי תלמיד, עם בדיקת פורמט לכל שדה =====
    'POST /api/student/save': async ({ me, body }) => {
      const s = await studentFor(me, body.id);
      const c = body.changes ?? {};
      const set = {};
      const text = (v, max = 120) => { const t = v == null ? '' : String(v).trim().slice(0, max); return t || null; };
      if ('lastName' in c) { set.last_name = text(c.lastName); if (!set.last_name) throw fail(400, 'שם המשפחה לא יכול להיות ריק'); }
      if ('firstName' in c) { set.first_name = text(c.firstName); if (!set.first_name) throw fail(400, 'השם הפרטי לא יכול להיות ריק'); }
      if ('firstNameFull' in c) { set.first_name_full = text(c.firstNameFull); if (!set.first_name_full) throw fail(400, 'השם הפרטי המלא לא יכול להיות ריק'); }
      if ('nickname' in c) set.nickname = text(c.nickname, 60);
      if ('firstNameEn' in c) set.first_name_en = text(c.firstNameEn);
      if ('lastNameEn' in c) set.last_name_en = text(c.lastNameEn);
      if ('phone' in c) {
        set.phone = c.phone ? usPhone(c.phone) : null;
        if (c.phone && !set.phone) throw fail(400, 'מספר אמריקאי צריך 10 ספרות אחרי הקידומת 1+');
      }
      if ('phoneAlt' in c) {
        set.phone_alt = c.phoneAlt ? intlPhone(c.phoneAlt) : null;
        if (c.phoneAlt && !set.phone_alt) throw fail(400, 'מספר הטלפון הנוסף לא תקין. צריך קידומת מדינה, למשל 972+');
      }
      if ('email' in c) {
        set.email = text(c.email, 254)?.toLowerCase() ?? null;
        if (set.email && !validEmail(set.email)) throw fail(400, 'כתובת המייל לא תקינה');
      }
      if ('birthDate' in c) { set.birth_date = c.birthDate || null; if (set.birth_date && !validDate(set.birth_date)) throw fail(400, 'תאריך לידה לועזי לא תקין'); }
      if ('birthHebrew' in c) set.birth_hebrew = c.birthHebrew ? hebrewBirth(c.birthHebrew) : null;
      if ('kvutzaYear' in c) { set.kvutza_year = c.kvutzaYear || null; if (set.kvutza_year && !KVUTZA_YEARS.includes(set.kvutza_year)) throw fail(400, 'שנת קבוצה לא תקינה'); }
      if ('acceptance' in c) { set.acceptance_terms = c.acceptance || null; if (set.acceptance_terms && !['none', 'required', 'signed'].includes(set.acceptance_terms)) throw fail(400, 'ערך לא תקין'); }
      if ('dormRoom' in c) set.dorm_room = text(c.dormRoom, 40);
      for (const [key, col, table] of [['dormId', 'dorm_id', 'dorms'], ['groupId', 'group_id', 'registration_groups'], ['yeshivaId', 'yeshiva_id', 'yeshivot']]) {
        if (!(key in c)) continue;
        set[col] = c[key] || null;
        if (set[col] && !(await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [set[col]])).rows.length) throw fail(400, 'הערך שנבחר לא קיים ברשימה');
      }
      const cols = Object.keys(set);
      if (!cols.length) return { ok: true };
      const before = Object.fromEntries(cols.map(col => [col, s[col] instanceof Date ? iso(s[col]) : s[col] ?? null]));
      await db.tx(async q => {
        await q.query(`UPDATE students SET ${cols.map((col, i) => `${col} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [s.id, ...cols.map(col => set[col])]);
        await audit(q, { userId: me.id, action: 'student.update', entity: 'student', entityId: s.id, before, after: set });
      });
      return { ok: true };
    },

    'POST /api/family/save': async ({ me, body }) => {
      const s = await studentFor(me, body.studentId);
      const c = body.changes ?? {};
      const set = {};
      const text = (v, max = 160) => { const t = v == null ? '' : String(v).trim().slice(0, max); return t || null; };
      for (const [key, col] of [['father', 'father_name'], ['mother', 'mother_name'], ['fatherOccupation', 'father_occupation'], ['motherOccupation', 'mother_occupation'],
        ['address', 'address'], ['city', 'city'], ['country', 'country'], ['postalCode', 'postal_code']]) {
        if (key in c) set[col] = text(c[key]);
      }
      for (const [key, col] of [['fatherPhone', 'father_phone'], ['motherPhone', 'mother_phone'], ['parentsPhoneAlt', 'parents_phone_alt']]) {
        if (!(key in c)) continue;
        set[col] = c[key] ? intlPhone(c[key]) : null;
        if (c[key] && !set[col]) throw fail(400, 'מספר טלפון לא תקין. מספר שאינו אמריקאי צריך קידומת מדינה, למשל 972+');
      }
      for (const [key, col] of [['fatherEmail', 'father_email'], ['motherEmail', 'mother_email']]) {
        if (!(key in c)) continue;
        set[col] = text(c[key], 254)?.toLowerCase() ?? null;
        if (set[col] && !validEmail(set[col])) throw fail(400, 'כתובת המייל לא תקינה');
      }
      const cols = Object.keys(set);
      if (!cols.length) return { ok: true };
      await db.tx(async q => {
        let familyId = (await q.query('SELECT family_id FROM student_families WHERE student_id = $1 LIMIT 1', [s.id])).rows[0]?.family_id;
        if (!familyId) {
          familyId = `f-${newId(8)}`;
          await q.query('INSERT INTO families (id) VALUES ($1)', [familyId]);
          await q.query('INSERT INTO student_families (student_id, family_id) VALUES ($1,$2)', [s.id, familyId]);
        }
        await q.query(`UPDATE families SET ${cols.map((col, i) => `${col} = $${i + 2}`).join(', ')} WHERE id = $1`, [familyId, ...cols.map(col => set[col])]);
        // שם האב לצורך (ב"ר ...) מתמלא אוטומטית משם האב של המשפחה
        if ('father_name' in set) await q.query('UPDATE students SET father_name = $2 WHERE id = $1', [s.id, set.father_name]);
        await audit(q, { userId: me.id, action: 'family.update', entity: 'student', entityId: s.id, after: set });
      });
      return { ok: true };
    },

    // ===== תמונות =====
    'GET /api/student/photo': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const id = url.searchParams.get('id');
      const s = (await db.query('SELECT s.id, s.group_id, array(SELECT class_id FROM class_members m WHERE m.student_id = s.id) AS class_ids FROM students s WHERE s.id = $1 AND s.deleted_at IS NULL', [id])).rows[0];
      if (!s || !canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.class_ids })) throw fail(404, 'לא נמצא');
      const thumb = url.searchParams.get('size') !== 'full';
      const row = (await db.query(`SELECT mime, ${thumb ? 'COALESCE(thumb, bytes)' : 'bytes'} AS data FROM student_photos WHERE student_id = $1`, [id])).rows[0];
      if (!row) throw fail(404, 'אין תמונה');
      // הכתובת כוללת גרסה (v), ולכן אפשר לשמור במטמון של המכשיר לאורך זמן, גם לעבודה בלי אינטרנט
      return { raw: Buffer.from(row.data), type: row.mime, cache: 'private, max-age=2592000, immutable' };
    },

    'POST /api/student/photo': async ({ me, body }) => {
      const s = await studentFor(me, body.id);
      if (body.remove === true) {
        await db.tx(async q => {
          // התמונה שהוסרה נשמרת בסל המחזור, ואדמין יכול להחזיר אותה
          const old = (await q.query('DELETE FROM student_photos WHERE student_id = $1 RETURNING mime, bytes, thumb', [s.id])).rows[0];
          if (old) await toBin(q, { kind: 'photo', refId: s.id, studentId: s.id, label: 'תמונת התלמיד', bytes: Buffer.from(old.bytes), mime: old.mime, payload: old.thumb ? { thumb: Buffer.from(old.thumb).toString('base64') } : null, by: me.id });
          await audit(q, { userId: me.id, action: 'student.photo_remove', entity: 'student', entityId: s.id });
        });
        return { ok: true, photoV: null };
      }
      const full = dataUrlBytes(body.full, 1_500_000);
      const thumb = dataUrlBytes(body.thumb, 120_000);
      if (!PHOTO_TYPES.has(full.mime) || !PHOTO_TYPES.has(thumb.mime)) throw fail(400, 'אפשר להעלות תמונה מסוג JPEG, PNG או WebP');
      const r = await db.query(`INSERT INTO student_photos (student_id, mime, bytes, thumb, updated_by) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (student_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, thumb = EXCLUDED.thumb, updated_at = now(), updated_by = EXCLUDED.updated_by
        RETURNING extract(epoch FROM updated_at)::bigint AS v`, [s.id, full.mime, full.bytes, thumb.bytes, me.id]);
      await audit(db, { userId: me.id, action: 'student.photo', entity: 'student', entityId: s.id });
      return { ok: true, photoV: Number(r.rows[0].v) };
    },

    // ===== פנימיות =====
    'POST /api/dorms/save': async ({ me, body }) => {
      need(me, 'lists.manage');
      const rows = Array.isArray(body.dorms) ? body.dorms.slice(0, 200) : [];
      await db.tx(async q => {
        let order = 0;
        for (const d of rows) {
          const name = String(d.name ?? '').trim().slice(0, 80);
          if (!name) continue;
          const id = d.id ? String(d.id) : `dorm-${newId(6)}`;
          await q.query(`INSERT INTO dorms (id, name, sort_order, is_active) VALUES ($1,$2,$3,$4)
            ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active`, [id, name, order++, d.is_active !== false]);
        }
        await audit(q, { userId: me.id, action: 'dorms.save', entity: 'settings', after: { count: rows.length } });
      });
      return { ok: true };
    },

    // ===== העדפות תצוגה: לכל משתמש משלו, וברירות מחדל לכולם (למי שמורשה) =====
    'GET /api/prefs': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const rows = (await db.query('SELECT key, value FROM user_prefs WHERE user_id = $1', [me.id])).rows;
      return { prefs: Object.fromEntries(rows.map(r => [r.key, r.value])), defaults: await getSetting(db, 'ui_defaults', {}), canSetDefaults: can(me, 'ui.defaults') };
    },
    'POST /api/prefs': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const key = String(body.key ?? '');
      if (!/^[a-z][a-zA-Z0-9.:_-]{0,60}$/.test(key)) throw fail(400, 'מפתח לא תקין');
      const value = JSON.stringify(body.value ?? null);
      if (value.length > 20_000) throw fail(413, 'ההעדפה גדולה מדי');
      if (body.asDefault === true) {
        need(me, 'ui.defaults');
        await db.tx(async q => {
          const current = (await q.query("SELECT value FROM settings WHERE key = 'ui_defaults' FOR UPDATE")).rows[0]?.value ?? {};
          await q.query("INSERT INTO settings (key, value) VALUES ('ui_defaults', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...current, [key]: JSON.parse(value) })]);
          await audit(q, { userId: me.id, action: 'ui.default', entity: 'settings', entityId: key });
        });
        return { ok: true };
      }
      await db.query(`INSERT INTO user_prefs (user_id, key, value) VALUES ($1,$2,$3)
        ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [me.id, key, value]);
      return { ok: true };
    },
  };
}
