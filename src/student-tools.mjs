// פעולות על תלמידים לעוזר ה־AI ולחיבור MCP (Claude, ChatGPT): הוספה, עדכון ומחיקה (לסל המחזור) של כמה תלמידים יחד,
// וייבוא מקישור לגיליון. הכל עובר דרך אותם נתיבים ואותן בדיקות הרשאה כמו המסכים, ונרשם ביומן הפעולות.
// בחיבור MCP הפעולות לא דורשות אישור נוסף מצד המערכת: Claude ו־ChatGPT שואלים או מאשרים לבד לפי הגדרות החיבור אצלם,
// ולכן כל פעולה מסומנת נכון (קריאה בלבד / משנה נתונים / הרסנית).
// בעוזר הפנימי כל פעולה היא הצעה שמוצגת ככרטיס, ומתבצעת רק אחרי שהמשתמש לחץ "מאשר" (כמו שאר ההצעות של העוזר).
import { can } from './permissions.mjs';
import { loadLookups, normalizeStudent, FIELD_LABEL } from './student-fields.mjs';
import { noKey } from './student-records.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const date = description => ({ type: 'string', description: `${description} (YYYY-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const STATUSES = ['active', 'trial', 'suspended', 'left'];
const MODES = ['create', 'upsert', 'update'];

const FAMILY = obj({ father: str('שם האב'), mother: str('שם האם'), fatherPhone: str('טלפון האב (מספר שאינו אמריקאי: עם קידומת מדינה)'), motherPhone: str('טלפון האם'),
  parentsPhoneAlt: str('טלפון נוסף של ההורים'), fatherEmail: str('מייל האב'), motherEmail: str('מייל האם'), fatherOccupation: str('עיסוק האב'), motherOccupation: str('עיסוק האם'),
  address: str('כתובת'), city: str('עיר'), country: str('מדינה'), postalCode: str('מיקוד') });
const STUDENT_FIELDS = {
  lastName: str('שם משפחה'), firstName: str('שם פרטי לתצוגה (למשל מ"מ). אם חסר, מחושב מהשם המלא'), firstNameFull: str('שם פרטי מלא (למשל מנחם מענדל)'), nickname: str('כינוי מבדיל'),
  firstNameEn: str('שם פרטי באנגלית'), lastNameEn: str('שם משפחה באנגלית'), groupId: str('קבוצת רישום: מזהה (מ־lookups_get) או שם'), yeshivaId: str('ישיבת המוצא: מזהה או שם'),
  kvutzaYear: str('שנת קבוצה, למשל תשפ״ז'), birthDate: date('תאריך לידה לועזי'), birthHebrew: str('תאריך לידה עברי: "23|כסלו|5766" או "כ״ג כסלו תשס״ו"'),
  phone: str('פלאפון אמריקאי'), phoneAlt: str('פלאפון נוסף, עם קידומת מדינה'), email: str('מייל'), dormId: str('פנימייה: מזהה או שם'), dormRoom: str('חדר'),
};
const NEW_STUDENT = obj({ ...STUDENT_FIELDS, enrolledOn: date('תאריך כניסה (ברירת מחדל: היום)'), status: str('סטטוס התחלתי (ברירת מחדל active)', { enum: STATUSES }), family: FAMILY }, ['lastName']);
const CHANGES = obj(STUDENT_FIELDS);

/** הפעולות לחיבור MCP. כל אחת: name, title, description, perm, input, run, ולפעולה שמשנה נתונים: write / destructive / idempotent. */
export function studentMcpTools() {
  return [
    { name: 'students_create', title: 'הוספת תלמידים', perm: 'students.create', write: true,
      description: 'הוספת תלמיד חדש אחד או יותר (עד 200 בקריאה). כל תלמיד נבדק ונשמר בנפרד: מחזיר לכל אחד את המזהה ואת המספר המזהה החדש (שתי אותיות ומספר, למשל OY0123), או את השגיאות שלו. חובה: lastName, ו־firstName או firstNameFull.',
      input: obj({ students: { type: 'array', minItems: 1, maxItems: 200, items: NEW_STUDENT, description: 'התלמידים להוספה' } }, ['students']),
      run: (a, api) => api.call('POST /api/students/create', { body: { students: a.students, source: 'mcp' } }) },
    { name: 'students_update', title: 'עדכון כמה תלמידים', perm: 'students.edit', write: true, destructive: true, idempotent: true,
      description: 'עדכון פרטים של תלמיד אחד או יותר (עד 200). לכל תלמיד: id, ושולחים רק את השדות שמשתנים ב־changes (פרטי התלמיד) וב־family (פרטי ההורים). status משנה סטטוס מהיום (או מ־statusFrom). מחזיר תוצאה לכל תלמיד.',
      input: obj({ items: { type: 'array', minItems: 1, maxItems: 200, items: obj({ id: str('מזהה התלמיד'), changes: CHANGES, family: FAMILY, status: str('סטטוס חדש', { enum: STATUSES }), statusFrom: date('הסטטוס החדש החל מ'), statusReason: str('סיבת שינוי הסטטוס') }, ['id']) } }, ['items']),
      run: (a, api) => api.call('POST /api/students/update', { body: { items: a.items } }) },
    { name: 'students_delete', title: 'מחיקת תלמידים (לסל המחזור)', perm: 'students.delete', write: true, destructive: true, idempotent: true,
      description: 'מחיקה של תלמיד אחד או יותר: התלמיד עובר לסל המחזור ונעלם מכל המסכים, מהרישום, מהדוחות ומהייצוא. רק אדמין יכול לשחזר אותו או למחוק לצמיתות, מתוך סל המחזור במערכת.',
      input: obj({ ids: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'string' }, description: 'מזהי התלמידים' } }, ['ids']),
      run: (a, api) => api.call('POST /api/students/delete', { body: { ids: a.ids } }) },
    { name: 'students_import_sheet', title: 'ייבוא תלמידים מגיליון Google', perm: 'students.create', write: true, destructive: true,
      description: 'ייבוא תלמידים מקישור לגיליון Google. העמודות מותאמות לשדות לפי הכותרות (או לפי mapping: { "כותרת": "שדה" }). mode: create = כל שורה היא תלמיד חדש (ברירת מחדל) · upsert = שורה עם מספר מזהה קיים מעדכנת אותו, ושורה בלי מספר נוספת · update = רק עדכון לפי מספר מזהה. fixed: ערך קבוע לשדה בכל השורות (למשל { "groupId": "פרידמן" }). קישור ל־Google Drive בעמודת התמונה מיובא כתמונה. הייבוא רץ ברקע: המצב ב־student_import_status. start: false = רק קריאה והתאמה, בלי להתחיל. הגיליון צריך להיות משותף ב"כל מי שיש לו את הקישור".',
      input: obj({ url: str('קישור לגיליון (docs.google.com/spreadsheets/...)'), mode: str('מצב הייבוא', { enum: MODES }), mapping: { type: 'object', description: 'כותרת -> שדה. שדות: studentNo, ' + Object.keys(FIELD_LABEL).filter(k => k !== 'studentNo').join(', '), additionalProperties: { type: 'string' } },
        fixed: { type: 'object', description: 'שדה -> ערך קבוע לכל השורות', additionalProperties: { type: 'string' } }, dateOrder: str('סדר בתאריכים כמו 9/8/2006', { enum: ['dmy', 'mdy'] }), start: { type: 'boolean', description: 'ברירת מחדל true' } }, ['url']),
      run: (a, api) => api.call('POST /api/students/import/sheet', { body: a }) },
    { name: 'student_import_status', title: 'מצב ייבוא תלמידים', perm: 'students.create',
      description: 'המצב של ייבוא תלמידים: כמה נוצרו, עודכנו, נכשלו (עם קוד וסיבה לכל שורה) ונשארו. בלי id: הייבואים האחרונים.',
      input: obj({ id: str('מזהה הייבוא (מ־students_import_sheet)') }),
      run: async (a, api) => {
        if (!a.id) return { imports: (await api.call('GET /api/students/imports')).imports.map(j => ({ id: j.id, status: j.status, source: j.source, counts: j.counts, createdAt: j.createdAt })) };
        const j = await api.call('GET /api/students/import/job', { query: { id: a.id } });
        return { id: j.id, status: j.status, counts: j.counts, failed: j.failed.slice(0, 60).map(f => ({ row: f.line, code: f.code, reason: f.reason })),
          done: j.done.slice(-60).map(d => ({ row: d.line, status: d.status, id: d.id, studentNo: d.studentNo, name: d.name, photo: d.photo })) };
      } },
  ];
}

const changedLabels = it => [...Object.keys(it.changes ?? {}), ...Object.keys(it.family ?? {})].map(k => FIELD_LABEL[k] ?? k);
const listText = names => (names.length > 5 ? `${names.slice(0, 5).join(', ')} ועוד ${names.length - 5}` : names.join(', '));

/**
 * הכלים לעוזר הפנימי (Claude Messages API). helpers: { db, me, propose, scope, nameOf } מתוך toolset ב־ai.mjs.
 * propose = null כשאין אפשרות לבצע פעולות; אז נשאר רק כלי הקריאה.
 */
export function studentAiTools({ db, me, propose, scope, nameOf }) {
  const tools = [];
  if (can(me, 'students.create') || can(me, 'students.edit')) tools.push({
    name: 'student_imports_status', label: () => 'בודק את מצב הייבוא',
    description: 'המצב של ייבואי התלמידים האחרונים (מקובץ או מגיליון): כמה נוצרו, עודכנו, נכשלו ונשארו, ולכל שורה שנכשלה קוד וסיבה.',
    input_schema: { type: 'object', properties: { id: { type: 'string', description: 'מזהה ייבוא מסוים (לא חובה)' } } },
    run: async input => {
      const rows = (await db.query(`SELECT id, status, source, rows, results, created_at FROM student_imports WHERE ($1::text IS NULL OR id = $1) AND (created_by = $2 OR $3) ORDER BY created_at DESC LIMIT 5`,
        [input.id ? String(input.id) : null, me.id, can(me, 'settings.manage')])).rows;
      return { imports: rows.map(j => {
        const r = Object.entries(j.results ?? {});
        const n = s => r.filter(([, x]) => x.status === s).length;
        return { id: j.id, status: j.status, source: j.source?.name ?? j.source?.kind, total: j.rows.length, created: n('created'), updated: n('updated'), failed: n('failed'),
          failures: r.filter(([, x]) => x.status === 'failed').slice(0, 20).map(([i, x]) => ({ row: j.source?.lines?.[Number(i)] ?? Number(i) + 2, code: x.code, reason: x.reason })) };
      }) };
    },
  });
  if (!propose) return tools;
  const inScope = async ids => {
    const all = new Map((await scope()).map(s => [s.id, s]));
    const missing = ids.filter(id => !all.has(id));
    if (missing.length) throw new Error(`תלמידים שלא נמצאו (או שאין הרשאה אליהם): ${missing.slice(0, 5).join(', ')}`);
    return Promise.all(ids.map(async id => (await nameOf(id)) ?? id));
  };
  const studentSchema = { type: 'object', description: 'שדות: lastName, firstName או firstNameFull, nickname, firstNameEn, lastNameEn, groupId (מזהה או שם), yeshivaId, kvutzaYear, birthDate (YYYY-MM-DD), birthHebrew, phone, phoneAlt, email, dormId, dormRoom, enrolledOn, status, family: { father, mother, fatherPhone, motherPhone, parentsPhoneAlt, fatherEmail, motherEmail, address, city, country, postalCode }' };

  if (can(me, 'students.create')) tools.push({
    name: 'propose_students_create', label: input => `מכין הוספה של ${Array.isArray(input.students) ? input.students.length : ''} תלמידים לאישורך`.replace('  ', ' '),
    description: 'הצעת הוספה של תלמיד חדש אחד או יותר (עד 200). לא נשמר דבר עד שהמשתמש מאשר. כל תלמיד מקבל מספר מזהה אוטומטית. חובה: lastName, ו־firstName או firstNameFull.',
    input_schema: { type: 'object', properties: { students: { type: 'array', items: studentSchema } }, required: ['students'] },
    run: async input => {
      const list = (Array.isArray(input.students) ? input.students : []).slice(0, 200);
      if (!list.length) throw new Error('צריך לפחות תלמיד אחד');
      const look = await loadLookups(db);
      const problems = list.map((s, i) => ({ i, errors: normalizeStudent(s, look).errors })).filter(x => x.errors.length);
      if (problems.length) throw new Error(problems.slice(0, 5).map(p => `תלמיד ${p.i + 1}: ${p.errors.map(e => e.reason).join(', ')}`).join(' · '));
      const names = list.map(s => `${s.lastName ?? ''} ${s.firstName ?? s.firstNameFull ?? ''}`.trim());
      return propose('students_create', { route: 'POST /api/students/create', body: { students: list, source: 'ai' } },
        { title: list.length > 1 ? `הוספת ${list.length} תלמידים` : 'הוספת תלמיד', icon: 'plus', to: listText(names), fields: [['מספר מזהה', 'יינתן אוטומטית']], confirm: 'מאשר ומוסיף' });
    },
  });
  if (can(me, 'students.edit')) tools.push({
    name: 'propose_students_update', label: input => `מכין עדכון של ${Array.isArray(input.items) ? input.items.length : ''} תלמידים לאישורך`.replace('  ', ' '),
    description: 'הצעת עדכון פרטים של תלמיד אחד או יותר (עד 200). לא משתנה דבר עד שהמשתמש מאשר. לכל תלמיד: student_id, ורק השדות שמשתנים ב־changes (פרטי התלמיד) וב־family (פרטי ההורים). status: סטטוס חדש מהיום.',
    input_schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { student_id: { type: 'string' }, changes: studentSchema, family: { type: 'object' }, status: { type: 'string', enum: STATUSES } }, required: ['student_id'] } } }, required: ['items'] },
    run: async input => {
      const items = (Array.isArray(input.items) ? input.items : []).slice(0, 200).map(it => ({ id: String(it.student_id ?? ''), changes: it.changes ?? {}, family: it.family ?? {}, ...(STATUSES.includes(it.status) ? { status: it.status } : {}) }));
      if (!items.length) throw new Error('צריך לפחות תלמיד אחד');
      const names = await inScope(items.map(it => it.id));
      const fields = [...new Set(items.flatMap(changedLabels))];
      return propose('students_update', { route: 'POST /api/students/update', body: { items } },
        { title: items.length > 1 ? `עדכון ${items.length} תלמידים` : 'עדכון פרטי תלמיד', icon: 'edit', to: listText(names),
          fields: [['שדות', fields.join(', ') || (items.some(i => i.status) ? 'סטטוס' : '—')], ...(items.length === 1 ? Object.entries({ ...items[0].changes, ...items[0].family }).slice(0, 8).map(([k, v]) => [FIELD_LABEL[k] ?? k, String(v)]) : [])], confirm: 'מאשר ומעדכן' });
    },
  });
  if (can(me, 'students.delete')) tools.push({
    name: 'propose_students_delete', label: input => `מכין מחיקה של ${Array.isArray(input.student_ids) ? input.student_ids.length : ''} תלמידים לאישורך`.replace('  ', ' '),
    description: 'הצעת מחיקה של תלמיד אחד או יותר: התלמיד עובר לסל המחזור (אדמין יכול לשחזר). לא נמחק דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { student_ids: { type: 'array', items: { type: 'string' } } }, required: ['student_ids'] },
    run: async input => {
      const ids = [...new Set((Array.isArray(input.student_ids) ? input.student_ids : []).map(String))].slice(0, 200);
      if (!ids.length) throw new Error('צריך לפחות תלמיד אחד');
      const names = await inScope(ids);
      return propose('students_delete', { route: 'POST /api/students/delete', body: { ids } },
        { title: ids.length > 1 ? `מחיקת ${ids.length} תלמידים` : 'מחיקת תלמיד', icon: 'trash', to: listText(names), fields: [['לאן', 'לסל המחזור (אדמין יכול לשחזר)']], confirm: 'מאשר ומוחק' });
    },
  });
  if (can(me, 'students.create')) tools.push({
    name: 'propose_import_sheet', label: () => 'מכין ייבוא מגיליון לאישורך',
    description: 'הצעת ייבוא תלמידים מקישור לגיליון Google. העמודות מותאמות לפי הכותרות. mode: create (כל שורה תלמיד חדש, ברירת מחדל), upsert (עדכון לפי מספר מזהה והוספת השאר), update (רק עדכון). fixed: ערך קבוע לשדה בכל השורות, למשל { "groupId": "פרידמן" }. הייבוא רץ ברקע אחרי האישור; המצב בכלי student_imports_status ובמסך הייבוא.',
    input_schema: { type: 'object', properties: { url: { type: 'string' }, mode: { type: 'string', enum: MODES }, fixed: { type: 'object' } }, required: ['url'] },
    run: async input => {
      const url = String(input.url ?? '').trim();
      if (!/docs\.google\.com\/spreadsheets\/d\//.test(url)) throw new Error('הקישור אינו קישור לגיליון Google');
      const mode = MODES.includes(input.mode) ? input.mode : 'create';
      if (mode !== 'create' && !can(me, 'students.edit')) throw new Error('אין למשתמש הרשאה לעדכן תלמידים');
      const fixed = input.fixed && typeof input.fixed === 'object' ? Object.fromEntries(Object.entries(input.fixed).map(([k, v]) => [k, String(v)])) : {};
      return propose('import_sheet', { route: 'POST /api/students/import/sheet', body: { url, mode, fixed, start: true } },
        { title: 'ייבוא תלמידים מגיליון', icon: 'download', to: url.slice(0, 90), fields: [['מצב', { create: 'כל שורה תלמיד חדש', upsert: 'עדכון לפי מספר מזהה, והוספת השאר', update: 'רק עדכון לפי מספר מזהה' }[mode]],
          ...Object.entries(fixed).map(([k, v]) => [`${FIELD_LABEL[k] ?? k} (לכל השורות)`, v])], confirm: 'מאשר ומתחיל' });
    },
  });
  return tools;
}

/** חיפוש לפי מספר מזהה (OY0123, oy-123) */
export const sameStudentNo = (a, b) => !!noKey(a) && noKey(a) === noKey(String(b ?? '').replace(/[\s.\-_]/g, ''));
