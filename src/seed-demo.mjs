// נתוני הדגמה בלבד: שמות מומצאים. זמני הסדרים לקוחים מההגדרות הנוכחיות בדעתא.
import { hashPassword } from './security.mjs';

const LAST = ['כהן', 'לוי', 'פרידמן', 'גולדברג', 'שפירא', 'רוזן', 'קליין', 'ברגר', 'וייס', 'שוורץ', 'הורוביץ', 'גרין', 'זילבר', 'ליברמן', 'אברהמי', 'מזרחי', 'פרץ', 'ביטון', 'דהן', 'אוחיון'];
const FIRST = ['מנחם מענדל', 'יוסף יצחק', 'שניאור זלמן', 'לוי יצחק', 'שמואל', 'ישראל', 'דוד', 'משה', 'אברהם', 'חיים', 'יעקב', 'אהרן', 'דובער', 'שלום', 'זלמן', 'בנימין', 'נחום', 'מרדכי', 'אליהו', 'פינחס'];
const YESHIVOT = ['צפת', 'כפר חב"ד', 'קרית גת', 'לוד', 'נחלת הר חב"ד', 'רמת אביב', 'טבריה', 'בוכארים', 'ירושלים', 'אור יהודה'];

export const DEMO_USERS = {
  admin: { email: 'admin@example.test', password: 'demo-admin-pass' },
  manager: { email: 'manager@example.test', password: 'demo-manager-pass' },
  registrar: { email: 'registrar@example.test', password: 'demo-registrar-pass' },
};
/** משתמשים נוספים בהדגמה בלבד (לא בבדיקות): צופה בהרשאת "קריאה בלבד" */
export const SHOWCASE_USERS = {
  readonly: { email: 'readonly@example.test', password: 'demo-readonly-pass', name: 'צופה (קריאה בלבד)' },
};

export async function seedDemo(db, { students = 72 } = {}) {
  const groups = [['friedman', 'קבוצת הרב פרידמן', 1], ['arshinov', 'קבוצת הרב ארשינוב', 2], ['bogrim', 'בוגרי קבוצה', 3]];
  for (const [id, name, order] of groups) await db.query('INSERT INTO registration_groups (id, name, sort_order) VALUES ($1,$2,$3)', [id, name, order]);
  for (const [i, name] of YESHIVOT.entries()) await db.query('INSERT INTO yeshivot (id, name, sort_order) VALUES ($1,$2,$3)', [`y${i}`, name, i]);

  // ארבעת הסדרים ונגלה מוצ"ש (עונתי, נספר בנגלה אחה"צ)
  const sedarim = [
    ['chb', 'חסידות בוקר', 1, null, 'ח״ב'], ['nb', 'נגלה בוקר', 2, null, 'נ״ב'], ['na', 'נגלה אחה"צ', 3, null, 'נ״א'], ['che', 'חסידות ערב', 4, null, 'ח״ע'],
    ['nm', 'נגלה מוצ"ש', 5, 'na', 'נ״מ'],
  ];
  for (const [id, name, order, bucket, short] of sedarim) {
    await db.query('INSERT INTO sedarim (id, name, sort_order, summary_bucket, active_from, active_until, short_name) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, name, order, bucket, id === 'nm' ? '2026-11-21' : null, id === 'nm' ? '2027-03-13' : null, short]);
  }
  const weekdays = [0, 1, 2, 3, 4];
  const times = { chb: ['07:30', '09:00'], nb: ['11:30', '14:15'], na: ['15:30', '19:00'], che: ['20:00', '21:30'] };
  for (const [id, [s, e]] of Object.entries(times)) for (const w of weekdays) await db.query('INSERT INTO seder_schedules VALUES ($1,$2,$3,$4)', [id, w, s, e]);
  await db.query("INSERT INTO seder_schedules VALUES ('chb', 5, '08:00', '09:00')");
  await db.query("INSERT INTO seder_schedules VALUES ('nm', 6, '19:30', '21:30')");

  for (let i = 0; i < students; i++) {
    const id = `s${String(i + 1).padStart(3, '0')}`;
    const group = groups[i % 3][0];
    await db.query(`INSERT INTO students (id, last_name, first_name, father_name, yeshiva_id, group_id, kvutza_year, enrolled_on)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, LAST[i % LAST.length], FIRST[Math.floor(i / LAST.length) % FIRST.length], FIRST[(i * 3 + 1) % FIRST.length], `y${i % YESHIVOT.length}`, group, group === 'bogrim' ? 'תשפ"ו' : 'תשפ"ז', '2026-10-12']);
    await db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, $2, '2026-10-12')", [id, i % 23 === 5 ? 'suspended' : 'active']);
    // פרטי קשר מומצאים: מספרי 555 ומיילים בדומיין example.test (שלא קיים באמת)
    const n = String(1000 + i).slice(-4);
    if (i % 5 !== 0) await db.query('UPDATE students SET phone = $2, email = $3 WHERE id = $1', [id, `929555${n}`, i % 3 === 0 ? `student${i}@example.test` : null]);
    await db.query('INSERT INTO families (id, father_name, mother_name, father_phone, mother_phone, father_email) VALUES ($1,$2,$3,$4,$5,$6)',
      [`fam-${id}`, FIRST[(i * 3 + 1) % FIRST.length], 'אם לדוגמה', i % 7 === 0 ? null : `718555${n}`, `347555${n}`, i % 2 ? `parent${i}@example.test` : null]);
    await db.query('INSERT INTO student_families VALUES ($1,$2)', [id, `fam-${id}`]);
  }

  for (const [role, u] of Object.entries(DEMO_USERS)) {
    await db.query('INSERT INTO users (id, display_name, email, role, password_hash) VALUES ($1,$2,$3,$4,$5)',
      [`u-${role}`, { admin: 'אדמין (הדגמה)', manager: 'מנהל (הדגמה)', registrar: 'רושם (הדגמה)' }[role], u.email, role, await hashPassword(u.password)]);
  }
  await db.query("INSERT INTO user_scopes VALUES ('u-registrar', 'group', 'friedman'), ('u-registrar', 'group', 'arshinov')");
  await db.query(`INSERT INTO settings (key, value) VALUES ('registration_window', '{"mode":"after_end","minutes":10}'),
    ('default_threshold', '{"kind":"count","value":15}')`);
}

/**
 * תוספת להדגמה בלבד (לא לבדיקות): נוכחות של שלושה שבועות, תמונות מצוירות, פנימיות, הערות, אישור, מסמך ומעקב מכשירים.
 * הכל מומצא ונוצר באופן קבוע (בלי אקראיות), כדי שההדגמה תיראה אותו דבר בכל הפעלה.
 */
export async function seedShowcase(db, cipher) {
  for (const [role, u] of Object.entries(SHOWCASE_USERS)) {
    await db.query('INSERT INTO users (id, display_name, email, role, password_hash) VALUES ($1,$2,$3,$4,$5)', [`u-${role}`, u.name, u.email, role, await hashPassword(u.password)]);
  }
  const students = (await db.query('SELECT id, first_name, last_name, group_id FROM students ORDER BY id')).rows;
  const rnd = seed => { let x = seed * 2654435761 % 4294967296; return () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; }; };

  const dorms = [['dorm-1', 'בניין 1414'], ['dorm-2', 'פלדמן'], ['dorm-3', 'איסטרן פארקוויי 770']];
  for (const [i, [id, name]] of dorms.entries()) await db.query('INSERT INTO dorms (id, name, sort_order) VALUES ($1,$2,$3)', [id, name, i]);
  const months = ['תשרי', 'חשוון', 'כסלו', 'טבת', 'שבט', 'אדר', 'ניסן', 'אייר', 'סיוון', 'תמוז', 'אב', 'אלול'];
  const colors = ['#3f5a48', '#7a4f00', '#34506b', '#6b3f5a', '#4f6b34', '#8a5a2c'];

  for (const [i, s] of students.entries()) {
    const r = rnd(i + 7);
    await db.query('UPDATE students SET dorm_id = $2, dorm_room = $3, birth_hebrew = $4, birth_date = $5, kvutza_year = $6 WHERE id = $1',
      [s.id, i % 9 === 0 ? null : dorms[i % 3][0], i % 9 === 0 ? null : `חדר ${100 + (i % 40)}`, `${1 + (i % 29)}|${months[i % 12]}|${5765 + (i % 3)}`,
        `${2005 + (i % 3)}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`, s.group_id === 'bogrim' ? 'תשפ״ו' : 'תשפ״ז']);
    if (i % 4 !== 3) {
      const initials = (s.last_name[0] ?? '') + (s.first_name[0] ?? '');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="${colors[i % colors.length]}"/><circle cx="100" cy="78" r="38" fill="#ffffff33"/><path d="M30 200c0-44 31-70 70-70s70 26 70 70z" fill="#ffffff33"/><text x="100" y="188" font-family="Arial" font-size="26" font-weight="700" fill="#fff" text-anchor="middle">${initials}</text></svg>`;
      await db.query('INSERT INTO student_photos (student_id, mime, bytes, thumb) VALUES ($1,$2,$3,$3)', [s.id, 'image/svg+xml', Buffer.from(svg, 'utf8')]);
    }
    // נוכחות: לכל תלמיד "רמת התמדה" קבועה; כמה תלמידים חלשים במיוחד
    const level = i % 11 === 4 ? 0.45 : i % 7 === 2 ? 0.68 : 0.9;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    for (let back = 21; back >= 1; back--) {
      const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - back);
      const date = d.toISOString().slice(0, 10);
      const wd = d.getUTCDay();
      if (wd === 6) continue;
      for (const [seder, start] of wd === 5 ? [['chb', '13:00']] : [['chb', '12:30'], ['nb', '16:30'], ['na', '20:30'], ['che', '01:00']]) {
        const v = r();
        const weak = seder === 'chb' ? 0.12 : 0;
        const status = back <= 3 && i % 11 === 4 ? 'absent' : v < level - weak - 0.08 ? 'present' : v < level - weak ? 'late' : 'absent';
        await db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),$6)`,
          [s.id, seder, date, status, `${date}T${start}:00Z`, status === 'late' ? 16 + Math.floor(r() * 30) : null]);
      }
    }
    if (i % 3 === 0) {
      const stage = i % 12;
      await db.query(`INSERT INTO smart_devices (student_id, form_choice, has_smart, parent_approval, parent_approval_on, filter_installed, filter_kind, filter_on, company, model, score_declared, score_technical, score_weighted, explain_weighted, next_action, follow_up_on)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`, [s.id,
        stage === 0 ? 'חכם' : stage === 3 ? 'חכם' : stage === 6 ? 'פשוט' : 'פשוט', stage === 0 || stage === 3 ? 'smart' : stage === 9 ? 'unknown' : 'simple',
        stage === 0 ? 'received' : stage === 3 ? 'requested' : 'none', stage === 0 ? '2026-11-02' : null, stage === 0 && i % 24 === 0, stage === 0 && i % 24 === 0 ? 'ע"י מענדי מרזל' : null, stage === 0 && i % 24 === 0 ? '2026-11-05' : null,
        stage === 0 ? 'Apple' : null, stage === 0 ? 'iPhone 15' : null, stage === 6 ? 36 : stage === 9 ? 55 : 12, stage === 6 ? 97 : stage === 9 ? 40 : 8, stage === 6 ? 98 : stage === 9 ? 52 : 10,
        stage === 6 ? 'לא הוצהר, וקיימת ראיה טכנית חזקה: iMessage חיובי במספר הישראלי (נתוני הדגמה).' : null, stage === 3 ? 'לבקש שוב אישור מההורים' : stage === 6 ? 'שיחת בירור עם התלמיד' : null, stage === 3 ? today : null]);
      if (stage === 6) await db.query(`UPDATE smart_devices SET explain_declared = $2, explain_technical = $3 WHERE student_id = $1`, [s.id,
        'בסיס 8 · טופס: פשוט +4 · שאלון: לא · הנהלה: ספק +14, צריך מעקב +8 (נתוני הדגמה).', 'iMessage חיובי במספר הישראלי ← כמעט ודאי מכשיר חכם = 97 (נתוני הדגמה).']);
      if (stage === 6) await db.query("INSERT INTO smart_device_checks (student_id, kind, result, source, checked_on) VALUES ($1,'imessage','positive','iBlueText','2026-10-19'), ($1,'whatsapp','positive','WA Lookup','2026-10-19')", [s.id]);
    }
  }
  await db.query(`INSERT INTO student_notes (student_id, visibility, body_plain, body_enc, author_id) VALUES ('s001','internal',NULL,$1,'u-admin'), ('s001','external','השתתף יפה בהתוועדות יו״ד שבט.',NULL,'u-admin')`,
    [cipher.encrypt('שיחה עם המשגיח על סדר חסידות בוקר. סוכם על מעקב שבועי.')]);
  await db.query(`INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, note_parents, created_by) VALUES ('demo-ap1','family_event',CURRENT_DATE,'chb',CURRENT_DATE + 1,'che','חתונת אח','u-admin')`);
  await db.query("INSERT INTO approval_students VALUES ('demo-ap1','s002'), ('demo-ap1','s008')");
  await db.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain, created_by) VALUES ('doc-demo1','s001','טופס רישום (הדגמה)','טופס רישום','external','text/plain',$1,$2,'u-admin')`,
    [80, Buffer.from('טופס רישום לדוגמה.\nשם: תלמיד לדוגמה.\nישיבה קודמת: צפת.\nהערות: מתמיד, אוהב ללמוד נגלה.', 'utf8')]);
  await db.query(`INSERT INTO faults (kind, severity, summary, details, user_id, student_id) VALUES ('attendance','warn','רישום אחרי שחלון הרישום נסגר. הרישום לא התקבל.','{"reason":"outside-registration-window"}','u-registrar','s004')`);

  // round 11, the bot: both channels on (not live), access for most students of the two groups, a demo mashgiach with a phone
  // (for the referral and the 3-digit requests), the admin's phone (to try the staff channel as yourself), and one automatic message
  await db.query("UPDATE users SET phone = '+19295550100' WHERE id = 'u-admin'");
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ('u-mashgiach', 'הרב משגיח לדוגמה', 'mashgiach@example.test', 'mashgiach', $1, '+19295550190')", [await hashPassword('demo-mashgiach-pass')]);
  await db.query("INSERT INTO user_scopes VALUES ('u-mashgiach', 'group', 'friedman'), ('u-mashgiach', 'group', 'arshinov')");
  await db.query("INSERT INTO settings (key, value) VALUES ('bot2', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify({ students: { enabled: true }, staff: { enabled: true } })]);
  for (const [i, s] of students.entries()) {
    if (s.group_id === 'bogrim' || i % 6 === 5) continue;
    await db.query("INSERT INTO bot_access (student_id, state, source, updated_by) VALUES ($1, 'open', 'evant', 'u-admin')", [s.id]);
  }
  await db.query("INSERT INTO bot_access_log (action, source, detail, user_id) VALUES ('import', 'evant', $1, 'u-admin')", [JSON.stringify({ groupId: 15711, note: 'קבוצת הניסיון (הדגמה)' })]);
  await db.query(`INSERT INTO bot_schedules (title, channel, enabled, schedule, audience, body, created_by) VALUES ('סיכום שבועי במוצאי שבת', 'students', false, $1, $2, $3, 'u-admin')`,
    [JSON.stringify({ every: 'weekly', days: [0], times: ['20:30'] }), JSON.stringify({ kind: 'access' }), '{פתיחה}\nהנוכחות שלך בשבוע האחרון: {נוכחות_שבוע}. מתחילת השנה: {נוכחות_שנה}.\nשבוע טוב!']);

  // round 23: two seder time rules, like the first ones of the live site, so the settings screen is not empty in the demo
  // (the demo only: the tests' seedDemo keeps the weekly table alone)
  await db.query(`INSERT INTO seder_rules (seder_id, sort_order, season, ends_at, note, created_by, updated_by) VALUES ('na', 1, 'winter', '18:45', 'דוגמה', 'u-admin', 'u-admin')`);
  await db.query(`INSERT INTO seder_rules (seder_id, sort_order, weekdays, rosh_chodesh, starts_at, note, created_by, updated_by) VALUES ('nb', 2, '{1,4}', true, '11:15', 'דוגמה', 'u-admin', 'u-admin')`);
}
