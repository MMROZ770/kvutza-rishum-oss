// סבב 11: חומר לימוד לכל סדר, בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
// הכל עובר דרך הנתיבים של src/study.mjs, ולכן אותן בדיקות הרשאה, אותו היקף ואותו יומן כמו במסכים. המקור נרשם (connector / assistant).
import { studyRoutes } from './study.mjs';
import { chavrutaRoutes } from './chavrutas.mjs';
import { can } from './permissions.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const SAVE_HELP = 'material: שם קצר ואחיד שלפיו ממיינים ומסננים (למשל "גמרא פסחים", "המשך תרס״ו מסלול א", "תניא"). אם כבר יש חומר באותו שם בכתיב אחר, נשמר הכתיב הקיים. '
  + 'detail: פירוט קצר רשות (למשל "עם גפ״ת", "חצי סדר"). chavrutaId (מ־chavrutas_list): החומר שייך לזוג ומופיע אצל שניהם; '
  + 'onlyForStudent: true = חומר אישי שלו עם החברותא הזו (גובר אצלו על החומר של הזוג). בלי chavrutaId: חומר אישי (לבד, שיעור, חלק אחר של הסדר). '
  + 'בלי id: רשומה חדשה (אותו חומר לאותו בעלים לא נרשם פעמיים). עם id: עדכון של רשומה קיימת.';

export function studyMcpTools() {
  return [
    { name: 'study_list', title: 'חומר לימוד', description: 'מה כל תלמיד לומד בכל סדר: שורה לכל תלמיד, סדר וחומר, עם החברותא אם החומר משותף לזוג. studentId: של תלמיד אחד. sederId: סדר אחד. material: רק חומר שמכיל את הטקסט (גם בלי גרשיים). materials: השמות האחידים ומספר הרשומות של כל אחד.',
      perm: 'students.view_full', input: obj({ studentId: str('מזהה תלמיד'), sederId: str('מזהה סדר (מ־lookups_get)'), material: str('חלק משם החומר') }),
      run: (a, api) => api.call('GET /api/study', { query: { student: a.studentId, seder: a.sederId, material: a.material } }) },
    { name: 'study_save', title: 'הוספה או עדכון של חומר לימוד', description: `רישום חומר לימוד לתלמיד בסדר. ${SAVE_HELP}`,
      perm: 'students.edit', write: true, idempotent: true,
      input: obj({ sederId: str('מזהה הסדר'), studentId: str('מזהה התלמיד'), material: str('שם החומר'), detail: str('פירוט קצר (רשות)'),
        chavrutaId: { type: 'integer', description: 'זוג חברותא (מ־chavrutas_list)' }, onlyForStudent: { type: 'boolean' }, id: { type: 'integer', description: 'רשומה קיימת לעדכון' } }, ['sederId', 'studentId', 'material']),
      run: (a, api) => api.call('POST /api/study/save', { body: { ...a, source: 'connector' } }) },
    { name: 'study_remove', title: 'הסרת חומר לימוד', description: 'הסרה של רשומת חומר לימוד (id מ־study_list). הרשומה נשארת בהיסטוריה. רשומה של זוג נעלמת אצל שניהם.',
      perm: 'students.edit', write: true, idempotent: true, destructive: true,
      input: obj({ id: { type: 'integer' } }, ['id']),
      run: (a, api) => api.call('POST /api/study/remove', { body: a }) },
    { name: 'study_rename', title: 'איחוד שמות של חומר לימוד', description: 'שינוי שם של חומר בכל הרשומות בבת אחת (גם בכתיב אחר של אותו שם), כדי לאחד שמות. from: השם הקיים. to: השם האחיד. sederId: רק בסדר אחד. מחזיר כמה רשומות עודכנו.',
      perm: 'students.edit', write: true, idempotent: true,
      input: obj({ from: str('השם הקיים'), to: str('השם החדש'), sederId: str('מזהה סדר (רשות)') }, ['from', 'to']),
      run: (a, api) => api.call('POST /api/study/rename', { body: a }) },
  ];
}

/**
 * הכלים לעוזר הפנימי (src/ai.mjs): קריאה ישירה, וכל שינוי כהצעה שממתינה לאישור המשתמש בכרטיס.
 * @param {{ db: any, me: any, propose: Function|null, nameOf: (id: string) => Promise<string|null> }} deps
 */
export function studyAiTools({ db, me, propose, nameOf }) {
  const r = { ...studyRoutes({ db }), ...chavrutaRoutes({ db }) };
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return r[key]({ me, url, body });
  };
  const tools = [];
  if (can(me, 'students.view_full')) tools.push({
    name: 'list_study', label: async input => (input.student_id ? `בודק מה ${(await nameOf(String(input.student_id))) ?? 'התלמיד'} לומד` : 'בודק את חומר הלימוד'),
    description: 'חומר הלימוד לפי תלמיד וסדר (עם החברותא כשהחומר משותף לזוג). student_id: של תלמיד אחד. seder_id: סדר אחד. material: רק חומר שמכיל את הטקסט. מחזיר גם את השמות האחידים ומספר הלומדים.',
    input_schema: { type: 'object', properties: { student_id: { type: 'string' }, seder_id: { type: 'string' }, material: { type: 'string' } } },
    run: async input => {
      const res = await call('GET /api/study', { query: { student: input.student_id, seder: input.seder_id, material: input.material } });
      return { sedarim: res.sedarim, rows: res.rows.slice(0, 400), total: res.rows.length, materials: res.materials.slice(0, 80) };
    },
  });
  if (!propose || !can(me, 'students.edit')) return tools;
  tools.push({
    name: 'propose_study', label: () => 'מכין חומר לימוד לאישורך',
    description: `הצעת רישום (או עדכון) של חומר לימוד לתלמיד בסדר. לא נשמר דבר עד שהמשתמש מאשר בכרטיס. ${SAVE_HELP.replace(/chavrutaId/g, 'chavruta_id').replace(/onlyForStudent/g, 'only_for_student')}`,
    input_schema: { type: 'object', properties: { seder_id: { type: 'string' }, student_id: { type: 'string' }, material: { type: 'string' }, detail: { type: 'string' },
      chavruta_id: { type: 'integer' }, only_for_student: { type: 'boolean' }, id: { type: 'integer' } }, required: ['seder_id', 'student_id', 'material'] },
    run: async input => {
      const cv = await call('GET /api/chavrutas', { query: { student: String(input.student_id) } });
      const seder = cv.sedarim.find(s => s.id === String(input.seder_id));
      if (!seder) throw new Error('סדר לא תקין');
      const pair = input.chavruta_id ? cv.pairs.find(p => p.id === Number(input.chavruta_id) && p.sederId === seder.id) : null;
      if (input.chavruta_id && !pair) throw new Error('החברותא לא נמצאה בסדר הזה');
      const body = { sederId: seder.id, studentId: String(input.student_id), material: String(input.material).slice(0, 80), detail: input.detail ? String(input.detail).slice(0, 160) : null,
        chavrutaId: pair?.id ?? null, onlyForStudent: input.only_for_student === true, id: input.id ?? null, source: 'assistant' };
      const partner = pair ? await nameOf(pair.a === body.studentId ? pair.b : pair.a) : null;
      return propose('study', { route: 'POST /api/study/save', body },
        { title: input.id ? 'עדכון חומר לימוד' : 'חומר לימוד', icon: 'list', to: (await nameOf(body.studentId)) ?? body.studentId,
          fields: [['סדר', seder.name], ['חומר', body.material], ...(body.detail ? [['פירוט', body.detail]] : []),
            ...(partner ? [['עם', `${partner}${body.onlyForStudent ? ' (רק אצלו)' : ' (משותף לשניהם)'}`]] : [])], confirm: 'מאשר ושומר' });
    },
  }, {
    name: 'propose_study_remove', label: () => 'מכין הסרת חומר לימוד לאישורך',
    description: 'הצעת הסרה של רשומת חומר לימוד (id מ־list_study). רשומה של זוג נעלמת אצל שניהם. נשארת בהיסטוריה. לא נעשה דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async input => {
      const res = await call('GET /api/study', {});
      const row = res.rows.find(x => x.id === Number(input.id));
      if (!row) throw new Error('הרשומה לא נמצאה');
      return propose('study_remove', { route: 'POST /api/study/remove', body: { id: row.id } },
        { title: 'הסרת חומר לימוד', icon: 'list', to: row.shared && row.partner ? `${row.student} ו${row.partner}` : row.student, fields: [['סדר', row.seder], ['חומר', row.material]], confirm: 'מאשר ומסיר' });
    },
  });
  return tools;
}
