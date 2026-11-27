// ייבוא מדעתא, בקריאה בלבד. אפשר להריץ שוב ושוב: כל רשומה נשמרת עם מזהה דעתא ומתעדכנת במקום.
// לא כותבים לדעתא כלום.
import { randomUUID, createHash } from 'node:crypto';
import { recordFault } from './faults.mjs';
import { addDays, localDate } from './schedule.mjs';
import { audit } from './store.mjs';
import { usPhone, intlPhone } from './phones.mjs';
import { KVUTZA_YEARS } from './people.mjs';
import { HDate } from '@hebcal/core';

const DAATA_ENDPOINT = 'https://daata-mcp.evant-mcp.workers.dev/mcp';
const TABLES = new Set(['bochurim', 'bochur_details', 'sedarim', 'approvals', 'attendance', 'yeshivot_gedolot', 'shiurim', 'kitot']);
/** מפתח המיון לכל טבלה (לדפדוף יציב). ברירת המחדל: id */
const ORDER = { bochur_details: 'bochur_id.asc' };

/** קורא דעתא דרך המחבר הקיים (אותו מחבר שהאזור האישי משתמש בו). */
export function createDaataReader({ apiKey, fetcher = fetch, endpoint = DAATA_ENDPOINT }) {
  if (!apiKey) throw new Error('Daatasys key missing');
  let id = 0;
  // A read is safe to repeat, so a dropped connection or a busy source retries the same page (twice, with a short wait)
  // instead of failing the whole run: a 35-day sync reads dozens of pages and used to fail if any one of them hiccuped.
  async function call(args) {
    for (let attempt = 0; ; attempt++) {
      try { return await callOnce(args); }
      catch (error) {
        if (attempt >= 2 || !error.transient) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt * 2 + 1)));
      }
    }
  }
  async function callOnce(args) {
    if (!TABLES.has(args.table)) throw new Error('Unsupported Daatasys read');
    const res = await fetcher(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(40_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-API-Key': apiKey },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'daata_read_records', arguments: args } }),
    }).catch(error => { throw Object.assign(error, { transient: true }); });
    if (!res.ok) throw Object.assign(new Error(`Daatasys ${args.table}: HTTP ${res.status}`), { transient: res.status >= 500 || res.status === 429 });
    const raw = await res.text().catch(error => { throw Object.assign(error, { transient: true }); });
    const envelope = JSON.parse(res.headers.get('content-type')?.includes('text/event-stream') ? raw.split('\n').find(l => l.startsWith('data: '))?.slice(6) : raw);
    if (envelope.error || envelope.result?.isError) {
      // פירוט השגיאה מהמקור (בלי נתונים), כדי שאפשר יהיה להבין מה לא עבד
      const detail = String(envelope.error?.message ?? envelope.result?.content?.find(c => c.type === 'text')?.text ?? '').replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`Daatasys ${args.table}: source error${detail ? ` (${detail})` : ''}`);
    }
    return JSON.parse(envelope.result.content.find(c => c.type === 'text').text);
  }
  return {
    /** כל השורות בטבלה, בדפים של 500, עם בדיקת שלמות. */
    async readAll(table, filters) {
      const rows = [];
      for (let offset = 0; ; offset += 500) {
        const page = await call({ table, offset, limit: 500, order: ORDER[table] ?? 'id.asc', ...(filters ? { filters } : {}) });
        const list = page.rows ?? page.data ?? page;
        if (!Array.isArray(list)) throw new Error(`Daatasys ${table}: unexpected shape`);
        rows.push(...list);
        if (list.length < 500) break;
      }
      // אותה שורה בשני דפים (שורה שנוספה בדעתא באמצע הקריאה מזיזה את הדפים): נשארת פעם אחת, בגרסה האחרונה שנקראה.
      // קודם זה הפיל את כל הסנכרון ("duplicate ids"), כמה פעמים ביום.
      const byId = new Map();
      for (const r of rows) byId.set(r.id ?? r.bochur_id, r);
      if (byId.size !== rows.length) console.log(`Daatasys ${table}: ${rows.length - byId.size} duplicate rows merged`);
      return [...byId.values()];
    },
  };
}

const iso = v => (v ? String(v).slice(0, 10) : null);
/** טלפון מדעתא -> פורמט בינלאומי. מספר שלא מצליחים לפענח נשמר כמות שהוא, כדי שלא יאבד. */
const phone = v => (v ? intlPhone(v) ?? String(v).trim().slice(0, 40) : null);
/** שנת קבוצה: מנרמלים את הגרשיים (תשפ"ז -> תשפ״ז) כדי שתתאים לרשימה הנפתחת */
const kvutzaYear = v => { if (!v) return null; const t = String(v).trim().replace(/["”“]|''/g, '״'); return KVUTZA_YEARS.includes(t) ? t : String(v).trim(); };
const email = v => (v ? String(v).trim().toLowerCase() : null);
const REASON_MAP = { home: 'home', travel_home: 'home', family: 'family_event', family_event: 'family_event', simcha: 'family_event', medical: 'medical',
  shlichus: 'shlichus', mission: 'shlichus', ohel: 'ohel', army: 'military', military: 'military' };
/** ימי השבוע של סדר לפי סוג היום בדעתא: רגיל = ראשון עד חמישי, שישי, שבת (מוצ"ש) */
const WEEKDAYS = { ragil: [0, 1, 2, 3, 4], weekday: [0, 1, 2, 3, 4], shishi: [5], friday: [5], shabbat: [6], motzash: [6] };
const SHORT_NAMES = [[/חסידות.*בוקר/, 'ח״ב'], [/נגלה.*בוקר/, 'נ״ב'], [/מוצ/, 'נ״מ'], [/נגלה.*(אחה|צהר)/, 'נ״א'], [/חסידות.*ערב/, 'ח״ע']];
const sederKey = name => String(name ?? '').replace(/["״׳']/g, '').replace(/^סדר\s+/, '').replace(/\s+/g, ' ').trim();
// בדעתא החודשים העבריים ממוספרים מניסן (1) עד אדר ב׳ (13). אומת מול התאריכים הלועזיים.
const HEB_MONTHS = ['ניסן', 'אייר', 'סיוון', 'תמוז', 'אב', 'אלול', 'תשרי', 'חשוון', 'כסלו', 'טבת', 'שבט', 'אדר', 'אדר ב׳'];
function hebrewBirth(day, month, year) {
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year) || day < 1 || day > 30 || month < 1 || month > 13 || year < 5600 || year > 5900) return null;
  const name = month === 12 && HDate.isLeapYear(year) ? 'אדר א׳' : HEB_MONTHS[month - 1];
  return `${day}|${name}|${year}`;
}

// השוואה בלי תלות בסדר המפתחות (המסד מחזיר JSON עם מפתחות ממוינים)
const canon = v => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v ?? null);
const same = (x, y) => JSON.stringify(canon(x)) === JSON.stringify(canon(y));
const hashOf = value => createHash('sha1').update(JSON.stringify(value)).digest('base64');

/**
 * ייבוא מדעתא. אפשר להריץ שוב ושוב (כל כמה דקות): מה שלא השתנה בדעתא לא נכתב שוב,
 * ועריכה שנעשתה במערכת הזו לא נדרסת (ראה migration 006).
 * @param {import('./db.mjs').Db} db
 * @param {{ readAll: (table: string, filters?: any[]) => Promise<any[]> }} reader
 * @param {{ since?: string, recentDays?: number|null, log?: (s: string) => void }} [options]
 *   since = מאיזה תאריך לייבא נוכחות · recentDays = רק הימים האחרונים (סנכרון שוטף); בלי ערך: הכל מ־since
 */
/**
 * השם הפרטי המלא, כשהוא רשום בדעתא בשדה "השם המלא" (אותו כלל שהאזור האישי משתמש בו):
 * רק כשהשם המלא ארוך מהשם הרשום ומסתיים בשם המשפחה. אחרת null, והמערכת פותחת את הקיצורים בעצמה (מ"מ -> מנחם מענדל).
 */
export function legacyFirstName(b, d) {
  const legacy = String(d?.legacy_full_name ?? '').replace(/\s+/g, ' ').trim();
  const last = String(b.last_name ?? '').trim();
  const recorded = `${b.first_name ?? ''} ${last}`.trim();
  if (!legacy || !last || legacy.length <= recorded.length || !legacy.endsWith(last)) return null;
  const first = legacy.slice(0, legacy.length - last.length).trim();
  return first && first !== String(b.first_name ?? '').trim() ? first.slice(0, 120) : null;
}

// marksOnly: only attendance (the final import after the launch: students and approvals edited here are never touched)
export async function importFromDaata(db, reader, { since = '2026-10-12', recentDays = null, authoritative = false, marksOnly = false, fromDate = null, log = () => {} } = {}) {
  const read = async (t, filters) => { const rows = await reader.readAll(t, filters); log(`${t}: ${rows.length}`); return rows; };
  const marksFrom = fromDate ?? (recentDays ? [addDays(localDate(), -recentDays), since].sort().at(-1) : since);
  const groups = await read('shiurim'); const yeshivot = await read('yeshivot_gedolot'); const kitot = await read('kitot'); const sedarim = await read('sedarim');
  const students = await read('bochurim'); const details = await read('bochur_details'); const approvals = await read('approvals');
  const attendance = await read('attendance', recentDays || fromDate ? [{ column: 'date', operator: 'gte', value: marksFrom }] : undefined);
  const counts = {};
  await db.tx(async q => {
    const up = async (sql, params) => q.query(sql, params);

    // "WHERE ... IS DISTINCT FROM": שורה שלא השתנתה לא נכתבת שוב (כך סנכרון שוטף כמעט לא נוגע במסד)
    for (const g of groups) await up(`INSERT INTO registration_groups (id, name, sort_order, daata_id) VALUES ($1,$2,$3,$1)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order
      WHERE (registration_groups.name, registration_groups.sort_order) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.sort_order)`, [g.id, g.name, g.order_index ?? 0]);
    for (const y of yeshivot) await up(`INSERT INTO yeshivot (id, name, sort_order, daata_id) VALUES ($1,$2,$3,$1)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order
      WHERE (yeshivot.name, yeshivot.sort_order) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.sort_order)`, [y.id, y.name, y.sort_order ?? 0]);
    for (const k of kitot) await up(`INSERT INTO classes (id, name, is_active, daata_id) VALUES ($1,$2,$3,$1)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = EXCLUDED.is_active
      WHERE (classes.name, classes.is_active) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.is_active)`, [k.id, k.name, k.is_active !== false]);

    // סדרים. בדעתא "חסידות בוקר" של יום שישי הוא סדר נפרד; כאן זה אותו סדר עם שעות אחרות ביום שישי.
    // לכן סדרים באותו שם מתמזגים לסדר אחד (הראשי הוא זה של ימי החול), והרישומים והאישורים עוברים אליו.
    const live = sedarim.filter(x => !x.archived_at);
    const byName = new Map();
    for (const x of live) { const k = sederKey(x.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(x); }
    const sederId = new Map();                                   // מזהה בדעתא -> מזהה הסדר הראשי
    const afternoonGroup = [...byName.values()].find(g => /אחה|צהר/.test(g[0].name ?? ''));
    for (const group of byName.values()) {
      const main = group.find(x => WEEKDAYS[x.day_type] === WEEKDAYS.ragil) ?? group[0];
      for (const x of group) sederId.set(x.id, main.id);
      const bucket = /מוצ/.test(main.name ?? '') && afternoonGroup ? sederId.get(afternoonGroup[0].id) ?? afternoonGroup[0].id : null;
      const short = SHORT_NAMES.find(([re]) => re.test(main.name ?? ''))?.[1] ?? null;
      const seasonal = /מוצ/.test(main.name ?? '');             // נגלה מוצ"ש: מפרשת ויצא עד פקודי (אפשר לשנות בהגדרות)
      await up(`INSERT INTO sedarim (id, name, sort_order, summary_bucket, is_active, short_name, active_from, active_until, daata_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$1)
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active, summary_bucket = EXCLUDED.summary_bucket,
          short_name = COALESCE(sedarim.short_name, EXCLUDED.short_name), active_from = COALESCE(sedarim.active_from, EXCLUDED.active_from), active_until = COALESCE(sedarim.active_until, EXCLUDED.active_until)
          WHERE (sedarim.name, sedarim.sort_order, sedarim.is_active, sedarim.summary_bucket) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.sort_order, EXCLUDED.is_active, EXCLUDED.summary_bucket)
            OR sedarim.short_name IS NULL`,
        [main.id, main.name, seasonal ? 90 : main.sort_order ?? 0, bucket, group.some(x => x.is_active !== false), short, seasonal ? '2026-11-21' : null, seasonal ? '2027-03-13' : null]);   // מוצ"ש תמיד אחרון בסדר היום
      for (const x of group) {
        if (!x.start_time || !x.end_time) continue;
        const off = new Set((x.off_weekdays ?? []).map(Number));
        for (const w of WEEKDAYS[x.day_type] ?? [0, 1, 2, 3, 4, 5, 6]) {
          if (off.has(w)) continue;
          const start = x.start_time_overrides?.[w] ?? x.start_time;
          const end = x.end_time_overrides?.[w] ?? x.end_time;
          await up(`INSERT INTO seder_schedules VALUES ($1,$2,$3,$4) ON CONFLICT (seder_id, weekday) DO NOTHING`, [main.id, w, String(start).slice(0, 5), String(end).slice(0, 5)]);
        }
      }
    }
    counts.sedarim = byName.size;

    const detailBy = new Map(details.map(d => [d.bochur_id, d]));
    const snapshots = new Map((await q.query('SELECT id, daata_snapshot FROM students')).rows.map(r => [r.id, r.daata_snapshot]));
    // תלמידים שפרטיהם נערכו במערכת הזו. בפעם הראשונה שנשמרת להם תמונת מצב מדעתא, העריכה לא נדרסת.
    const editedHere = new Set((await q.query("SELECT DISTINCT entity_id FROM audit_log WHERE action IN ('student.update','family.update') AND user_id NOT LIKE 'import:%'")).rows.map(r => r.entity_id));
    const liveStudents = students.filter(x => !x.deleted_at);
    // תלמיד שנמחק כאן (בסל המחזור, או נמחק לצמיתות) לא מתעדכן מדעתא, כדי שפרטים שנמחקו לא יחזרו.
    // אחרי שחזור, הסנכרון הבא משווה לתמונת המצב הישנה ומעדכן את מה שהשתנה בדעתא בינתיים.
    const binned = new Set((await q.query('SELECT id FROM students WHERE deleted_at IS NOT NULL')).rows.map(r => r.id));
    let changedStudents = 0;
    for (const b of marksOnly ? [] : liveStudents) {
      if (binned.has(b.id)) continue;
      const d = detailBy.get(b.id) ?? {};
      // הפלאפון הראשי הוא אמריקאי. מספר שאינו אמריקאי (למשל ישראלי) עובר לשדה "פלאפון נוסף".
      const main = usPhone(b.phone);
      const other = phone(d.extra_phone) ?? (main ? null : phone(b.phone));
      const enrolled = iso(b.enrollment_date) ?? iso(b.created_at);
      const student = { last_name: b.last_name, first_name: b.first_name, first_name_en: d.first_name_en ?? null, last_name_en: d.last_name_en ?? null, birth_date: iso(b.birth_date),
        photo_url: b.photo_url ?? null, yeshiva_id: b.yeshiva_gedola_id ?? null, group_id: b.shiur_id ?? null, kvutza_year: kvutzaYear(b.kvutza_year),
        phone: main, phone_alt: other, email: email(d.student_email), enrolled_on: enrolled, exit_on: iso(b.exit_date), father_name: b.parent_name ?? null,
        first_name_full: legacyFirstName(b, d) };
      const family = { father_name: b.parent_name ?? null, mother_name: d.mother_name ?? null, father_occupation: d.father_occupation ?? null, mother_occupation: d.mother_occupation ?? null,
        father_phone: phone(b.parent_phone), mother_phone: phone(d.mother_mobile), parents_phone_alt: phone(d.home_phone), father_email: email(b.parent_email), mother_email: email(d.mother_email),
        address: d.address ?? null, city: d.city ?? null, country: d.country ?? null, postal_code: d.postal_code ?? null };
      const status = b.status === 'left' ? 'left' : b.status === 'leave' || b.status === 'suspended' ? 'suspended' : b.is_trial ? 'trial' : 'active';
      const state = { status, from: iso(b.status_changed_at) ?? enrolled, reason: b.status_reason ?? null, enrolled, classes: [b.kita_niglah_id, b.kita_chassidut_id].filter(Boolean) };
      const snap = { student, family, state };
      const known = snapshots.has(b.id);
      const prev = snapshots.get(b.id) ?? null;
      if (known && prev && same(prev, snap)) continue;                 // לא השתנה בדעתא מאז המשיכה האחרונה
      changedStudents++;
      // אילו שדות לעדכן: רק מה שהשתנה בדעתא מאז המשיכה האחרונה. בלי תמונת מצב קודמת: הכל, אלא אם התלמיד נערך כאן.
      const changed = (part, incoming) => Object.keys(incoming).filter(k => (prev ? !same(prev[part]?.[k], incoming[k]) : !editedHere.has(b.id)));
      const familyId = `fam-${b.id}`;
      if (!known) {
        const cols = Object.keys(student);
        await up(`INSERT INTO students (id, ${cols.join(', ')}, birth_hebrew, daata_snapshot, daata_id) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2}, $${cols.length + 3}, $1)`,
          [b.id, ...cols.map(c => student[c]), hebrewBirth(b.birth_hebrew_day, b.birth_hebrew_month, b.birth_hebrew_year), JSON.stringify(snap)]);
      } else {
        const cols = changed('student', student);
        await up(`UPDATE students SET ${cols.map((c, i) => `${c} = $${i + 3}, `).join('')}birth_hebrew = COALESCE(birth_hebrew, $2), daata_snapshot = $${cols.length + 3}${cols.length ? ', updated_at = now()' : ''} WHERE id = $1`,
          [b.id, hebrewBirth(b.birth_hebrew_day, b.birth_hebrew_month, b.birth_hebrew_year), ...cols.map(c => student[c]), JSON.stringify(snap)]);
      }
      // סטטוס: מחליפים את התקופה שיובאה מדעתא, בלי לגעת בתקופות שהוזנו במערכת החדשה
      if (!prev || !same(prev.state, state)) {
        await up("DELETE FROM student_status_periods WHERE student_id = $1 AND created_by = 'import:daata'", [b.id]);
        await up("INSERT INTO student_status_periods (student_id, status, starts_on, reason, created_by) VALUES ($1,$2,$3,$4,'import:daata')", [b.id, status, state.from, state.reason]);
        if (status !== 'active') await up("INSERT INTO student_status_periods (student_id, status, starts_on, created_by) SELECT $1, 'active', $2::date, 'import:daata' WHERE $2::date < $3::date",
          [b.id, enrolled, iso(b.status_changed_at) ?? '9999-12-31']);
        for (const classId of state.classes) await up('INSERT INTO class_members VALUES ($1,$2) ON CONFLICT DO NOTHING', [classId, b.id]);
      }
      // משפחה: אחת לכל תלמיד בשלב הזה (איחוד אחים לפי טלפון ומייל ייעשה בנפרד)
      const hasFamily = known && (await q.query('SELECT 1 FROM families WHERE id = $1', [familyId])).rows.length > 0;
      if (!hasFamily) {
        const cols = Object.keys(family);
        await up(`INSERT INTO families (id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) ON CONFLICT (id) DO NOTHING`, [familyId, ...cols.map(c => family[c])]);
        await up('INSERT INTO student_families VALUES ($1,$2) ON CONFLICT DO NOTHING', [b.id, familyId]);
      } else {
        const cols = changed('family', family);
        if (cols.length) await up(`UPDATE families SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [familyId, ...cols.map(c => family[c])]);
      }
    }
    counts.students = liveStudents.length;

    const known = new Set((await q.query('SELECT id FROM students')).rows.map(r => r.id));
    const approvalState = new Map((await q.query('SELECT id, daata_hash FROM approvals WHERE daata_id IS NOT NULL')).rows.map(r => [r.id, r.daata_hash]));
    let ap = 0;
    let changedApprovals = 0;
    for (const a of marksOnly ? [] : approvals) {
      if (!known.has(a.bochur_id) || !sederId.has(a.start_seder_id) || !sederId.has(a.end_seder_id)) continue;
      ap++;
      const values = [a.id, REASON_MAP[a.category] ?? 'other', iso(a.start_date), sederId.get(a.start_seder_id), iso(a.end_date), sederId.get(a.end_seder_id),
        a.recurrence_weekdays?.length ? a.recurrence_weekdays.map(Number) : null, iso(a.recurrence_until), a.note ?? null, a.created_at,
        a.status === 'cancelled' || a.cancelled_at ? (a.cancelled_at ?? a.updated_at) : null];
      const hash = hashOf([...values, a.bochur_id]);
      if (approvalState.get(a.id) === hash) continue;                  // לא השתנה בדעתא
      changedApprovals++;
      // אישור שבוטל במערכת הזו נשאר מבוטל, גם אם בדעתא הוא עדיין פעיל
      await up(`INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, recurrence_weekdays, recurrence_until, note_parents, created_by, created_at, cancelled_at, daata_hash, daata_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'import:daata',$10,$11,$12,$1)
        ON CONFLICT (id) DO UPDATE SET reason = EXCLUDED.reason, starts_on = EXCLUDED.starts_on, start_seder = EXCLUDED.start_seder, ends_on = EXCLUDED.ends_on,
          end_seder = EXCLUDED.end_seder, recurrence_weekdays = EXCLUDED.recurrence_weekdays, recurrence_until = EXCLUDED.recurrence_until,
          note_parents = EXCLUDED.note_parents, daata_hash = EXCLUDED.daata_hash,
          cancelled_at = CASE WHEN approvals.cancelled_by IS NOT NULL THEN approvals.cancelled_at ELSE EXCLUDED.cancelled_at END`, [...values, hash]);
      await up('INSERT INTO approval_students VALUES ($1,$2) ON CONFLICT DO NOTHING', [a.id, a.bochur_id]);
    }
    counts.approvals = ap;

    // נוכחות: רק רישומים אמיתיים (נוכח / איחור / חסר). היעדרויות מאושרות שנוצרו אוטומטית בדעתא לא מיובאות,
    // כי במערכת החדשה האישור עצמו מכסה את הסדר.
    // רישום שהגיע מהייבוא: דעתא היא הקובעת (כל שינוי שם מתעדכן כאן). רישום שנעשה במערכת הזו: רק רישום מאוחר יותר בדעתא מחליף אותו.
    let marks = 0;
    const existing = new Map((await q.query(`SELECT m.student_id, m.seder_id, to_char(m.on_date, 'YYYY-MM-DD') AS d, m.marked_at, m.status, m.late_minutes, e.user_id AS by, e.outcome_reason AS reason
      FROM attendance_marks m LEFT JOIN attendance_events e ON e.id = m.event_id WHERE m.on_date >= $1`, [marksFrom])).rows
      .map(m => [`${m.student_id}|${m.seder_id}|${m.d}`, { at: new Date(m.marked_at).getTime(), status: m.status, late: m.late_minutes, by: m.by, source: String(m.reason ?? '').startsWith('daata:') ? m.reason.slice(6) : null, studentId: m.student_id, sederId: m.seder_id, date: m.d }]));
    const inSource = new Set();
    const apply = async (studentId, seder, date, status, at, late, reason) => {
      const eventId = randomUUID();
      await up(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome, outcome_reason, late_minutes)
        VALUES ($1,$2,$3,$4,$5,$6,'import:daata','applied',$7,$8)`, [eventId, studentId, seder, date, status, at, reason, late]);
      await up(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at, event_id = EXCLUDED.event_id, late_minutes = EXCLUDED.late_minutes`,
        [studentId, seder, date, status === 'clear' ? 'cleared' : status, at, eventId, late]);
      marks++;
    };
    for (const r of attendance) {
      const date = iso(r.date);
      const seder = sederId.get(r.seder_id);
      if (!known.has(r.bochur_id) || !seder || date < marksFrom) continue;
      if (r.status === 'absent' && r.is_excused) {
        // launch import: a mark made here during the trial period does not survive over an excused absence in Daatasys
        const mine = authoritative ? existing.get(`${r.bochur_id}|${seder}|${date}`) : null;
        if (mine && mine.by !== 'import:daata' && mine.status !== 'cleared') {
          await apply(r.bochur_id, seder, date, 'clear', new Date(mine.at).toISOString(), null, 'daata:excused');
          marks--;
          existing.set(`${r.bochur_id}|${seder}|${date}`, { ...mine, status: 'cleared' });
        }
        continue;
      }
      const status = r.status === 'present' ? 'present' : r.status === 'late' ? 'late' : r.status === 'absent' ? 'absent' : null;
      if (!status) continue;
      const at = r.marked_at ?? r.updated_at ?? r.created_at;
      const time = new Date(at).getTime();
      const key = `${r.bochur_id}|${seder}|${date}`;
      const late = status === 'late' && Number.isInteger(r.late_minutes) && r.late_minutes >= 0 && r.late_minutes <= 600 ? r.late_minutes : null;
      const cur = existing.get(key);
      inSource.add(key);
      if (cur) {
        if (cur.by === 'import:daata') {
          if (cur.status === status && cur.late === late) continue;
          // The same Daatasys row changed (for example a tablet that uploaded its marks hours later, after the
          // automatic absence was already created): Daatasys decides, whatever the tap time says.
          // A different Daatasys row in the same slot (two sedarim merged into one here): a real mark beats an
          // absence, and between two of the same kind the later one stays.
          if (cur.source && cur.source !== r.id && cur.status !== 'cleared') {
            const rank = s => (s === 'absent' ? 0 : 1);
            if (rank(cur.status) > rank(status) || (rank(cur.status) === rank(status) && cur.at > time)) continue;
          }
        } else if (!authoritative && cur.status !== 'cleared' && cur.at >= time) continue;   // a later mark made here stays (a "clear" made here never hides a real Daatasys mark)
      }
      existing.set(key, { at: time, status, late, by: 'import:daata', source: r.id });
      await apply(r.bochur_id, seder, date, status, at, late, `daata:${r.id}`);
    }
    // רישום שנמחק בדעתא (או הפך להיעדרות מאושרת): מתנקה גם כאן, רק אם הגיע מהייבוא.
    // בלם בטיחות: אם "נעלמו" יותר מחמישית מהרישומים של יום, כנראה שהקריאה מדעתא הייתה חלקית, ולא מנקים כלום.
    const gone = [...existing.entries()].filter(([key, m]) => m.by === 'import:daata' && m.status !== 'cleared' && m.studentId && !inSource.has(key));
    const perDay = new Map();
    for (const [, m] of existing) if (m.by === 'import:daata' && m.studentId) perDay.set(m.date, (perDay.get(m.date) ?? 0) + 1);
    const goneByDay = new Map();
    for (const [, m] of gone) goneByDay.set(m.date, (goneByDay.get(m.date) ?? 0) + 1);
    const suspicious = [...goneByDay].filter(([date, n]) => n > 5 && n > (perDay.get(date) ?? 0) / 5).map(([date]) => date);
    let cleared = 0;
    for (const [, m] of gone) {
      if (suspicious.includes(m.date)) continue;
      await apply(m.studentId, m.sederId, m.date, 'clear', new Date(m.at).toISOString(), null, 'daata:removed');
      marks--; cleared++;
    }
    if (suspicious.length) await recordFault(q, { kind: 'sync', severity: 'warn', summary: 'סנכרון מדעתא: בימים מסוימים חסרים רישומים רבים במקור. לא נמחק דבר; ייבדק שוב בסנכרון הבא.', details: { dates: suspicious } });
    counts.marks = marks;
    counts.changed = { students: changedStudents, approvals: changedApprovals, cleared };
    if (marks || cleared || changedStudents || changedApprovals) await audit(q, { userId: 'import:daata', action: 'import.daata', after: counts });
  });
  log(`imported: ${JSON.stringify(counts)}`);
  return counts;
}
