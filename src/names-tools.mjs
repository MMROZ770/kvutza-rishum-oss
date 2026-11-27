// סבב 10 (שמות): חברותות, רשימת נוכחים מטקסט וזיהוי שמות, בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
// הכל עובר דרך הנתיבים של src/chavrutas.mjs ו־src/attendance-text.mjs, ולכן אותן בדיקות הרשאה, אותו היקף ואותו יומן כמו במסכים.
// ב־MCP כלי כתיבה מתבצעים מיד (Claude ו־ChatGPT מבקשים אישור לפי ההגדרה של המשתמש אצלם); בעוזר הפנימי כל שינוי מוצג קודם ככרטיס לאישור.
import { chavrutaRoutes } from './chavrutas.mjs';
import { attendanceText } from './attendance-text.mjs';
import { can } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { displayNames } from './store.mjs';
import { canAccessStudent } from './permissions.mjs';
import { matchName, parseNameList } from '../public/name-match.mjs';
import { hebrewDate } from '../public/hebrew.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const date = description => ({ type: 'string', description: `${description} (YYYY-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

/** הזוגות בצורה קריאה: שמות, סדר ותווית */
function readable(r, { studentId = null } = {}) {
  const people = new Map(r.people.map(p => [p.id, p]));
  const seder = new Map(r.sedarim.map(s => [s.id, s.name]));
  return r.pairs.map(p => {
    const other = studentId ? (p.a === studentId ? p.b : p.a) : null;
    return { id: p.id, sederId: p.sederId, seder: seder.get(p.sederId) ?? p.sederId, label: p.label ?? undefined,
      ...(other ? { partnerId: other, partner: people.get(other)?.name ?? other } : { studentA: { id: p.a, name: people.get(p.a)?.name ?? p.a }, studentB: { id: p.b, name: people.get(p.b)?.name ?? p.b } }),
      ended: p.ended ? true : undefined, studentLeft: p.left ? true : undefined };
  });
}

/** התלמידים בהיקף של המשתמש (לזיהוי שמות), שורה אחת לכל תלמיד, בלי מי שעזב */
async function scopedStudents(db, me) {
  const base = await cacheFor(db).base();
  const seen = new Set();
  const rows = base.rows.filter(s => !seen.has(s.id) && seen.add(s.id));
  const names = displayNames(rows);
  // round 22: never a test group's student (src/test-groups.mjs)
  return rows.filter(s => s.status !== 'left' && (!s.group_is_test || me?.reviewer) && canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.classIds }))
    .map(s => ({ id: s.id, name: names.get(s.id), last_name: s.last_name, first_name: s.first_name, first_name_full: s.first_name_full, nickname: s.nickname, first_name_en: s.first_name_en, last_name_en: s.last_name_en, father_name: s.father_name, group: s.group_name }));
}

const TEXT_HELP = 'הטקסט כפי שנכתב: שמות מופרדים בפסיקים, בשורות או ב"ו", ואפשר לכתוב בתחילתו את הסדר (ח״ב, נגלה) והתאריך (אתמול, ח׳ כסלו). '
  + 'מזהה ראשי תיבות (מ.כ), קיצורים (שמ׳, מ"מ), כינויים (מענדי, יוסי, שמוליק), כתיב שונה ושגיאות קטנות. "איחור 10" אחרי שם = איחור.';

/** הכלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs: perm, write, destructive, idempotent. */
export function namesMcpTools({ db }) {
  return [
    { name: 'chavrutas_list', title: 'חברותות', description: 'רשימת החברותות לפי סדר: כל זוג פעם אחת, עם תווית (גירסא, גאולה ומשיח) אם יש. studentId: החברותות של תלמיד אחד (גם כשיש לו כמה באותו סדר). sederId: סדר אחד. includeHistory: גם זוגות שהסתיימו ותלמידים שעזבו.',
      perm: 'students.view_full', input: obj({ studentId: str('מזהה תלמיד'), sederId: str('מזהה סדר (מ־lookups_get)'), includeHistory: { type: 'boolean' } }),
      run: async (a, api) => {
        const r = await api.call('GET /api/chavrutas', { query: { student: a.studentId, seder: a.sederId, history: a.includeHistory ? 1 : undefined } });
        return { sedarim: r.sedarim, chavrutas: readable(r, { studentId: a.studentId ?? null }) };
      } },
    { name: 'chavruta_save', title: 'הוספה או עדכון של חברותא', description: 'הוספת זוג חברותא בסדר מסוים (נרשם פעם אחת ומופיע אצל שניהם), או עדכון התווית של זוג קיים. אם הזוג כבר רשום בסדר, מתעדכנת רק התווית. id: לעריכת זוג קיים (שינוי סדר או תלמיד סוגר את הזוג הישן ופותח חדש).',
      perm: 'students.edit', write: true, idempotent: true,
      input: obj({ sederId: str('מזהה הסדר'), studentId: str('מזהה התלמיד'), partnerId: str('מזהה החברותא'), label: str('תווית רשות, למשל גירסא או גאולה ומשיח'), id: { type: 'integer', description: 'זוג קיים לעריכה' } }, ['sederId', 'studentId', 'partnerId']),
      run: (a, api) => api.call('POST /api/chavrutas/save', { body: a }) },
    { name: 'chavruta_remove', title: 'הסרת חברותא', description: 'הסרת זוג חברותא (לפי id, או לפי סדר ושני התלמידים). הזוג נשאר בהיסטוריה.',
      perm: 'students.edit', write: true, idempotent: true, destructive: true,
      input: obj({ id: { type: 'integer' }, sederId: str('מזהה הסדר'), studentId: str('מזהה תלמיד'), partnerId: str('מזהה החברותא') }),
      run: (a, api) => api.call('POST /api/chavrutas/remove', { body: a }) },
    { name: 'attendance_from_text', title: 'רישום נוכחות מרשימת שמות', description: `רישום נוכחות (נוכח, או איחור) מרשימת שמות בטקסט חופשי, בדיוק כמו רשימה שמשגיח שולח בסמס. מחזיר את נוסח האישור (reply) ומה נרשם, מה כבר היה רשום, מה לא זוהה ומה לא בוודאות. ${TEXT_HELP} `
      + 'בלי סדר ותאריך: הסדר שמתקיים עכשיו או זה שהסתיים לאחרונה. dryRun: true = רק תצוגה מקדימה, בלי לרשום (מומלץ לפני רישום). studentIds: רשימת מזהים מוכנה במקום טקסט. רושם: רק בחלון הרישום ורק בקבוצות שלו.',
      perm: 'attendance.mark', write: true, idempotent: true, destructive: true,
      input: obj({ text: str(TEXT_HELP), sederId: str('מזהה סדר (במקום מה שכתוב בטקסט)'), date: date('תאריך (במקום מה שכתוב בטקסט)'), dryRun: { type: 'boolean' }, studentIds: { type: 'array', items: { type: 'string' } } }),
      run: (a, api) => api.call('POST /api/attendance/text', { body: a }) },
    { name: 'name_match', title: 'זיהוי שם של תלמיד', description: 'מי התלמיד שנכתב: מחזיר מועמדים עם ציון ודאות (0–1), מהטוב ביותר. מבין ראשי תיבות, קיצורים, כינויים, כתיב שונה, סדר משפחה/פרטי ותעתיק לאנגלית. list: true = הטקסט הוא רשימה של כמה שמות (מחזיר מזוהים, לא בטוחים ולא מזוהים). רק תלמידים בהיקף של המשתמש.',
      perm: null, input: obj({ query: str('השם או הרשימה'), list: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, ['query']),
      run: async (a, api) => {
        if (!can(api.me, 'students.view_full') && !can(api.me, 'attendance.mark')) throw Object.assign(new Error('אין הרשאה'), { status: 403 });
        const students = await scopedStudents(db, api.me);
        const byId = new Map(students.map(s => [s.id, s]));
        if (a.list) {
          const r = parseNameList(String(a.query ?? ''), students);
          return { matched: r.matched.map(m => ({ ...m, name: byId.get(m.studentId)?.name, group: byId.get(m.studentId)?.group })), ambiguous: r.ambiguous, unknown: r.unknown };
        }
        return { candidates: matchName(String(a.query ?? ''), students, { limit: a.limit ?? 5 }).map(c => ({ ...c, group: byId.get(c.studentId)?.group })) };
      } },
  ];
}

/**
 * הכלים לעוזר הפנימי (src/ai.mjs): קריאה ישירה, וכל שינוי כהצעה שממתינה לאישור המשתמש בכרטיס.
 * @param {{ db: any, cipher: any, me: any, propose: Function|null, nameOf: (id: string) => Promise<string|null> }} deps
 */
export function namesAiTools({ db, cipher, me, propose, nameOf }) {
  const r = chavrutaRoutes({ db });
  const texts = attendanceText({ db, cipher });
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return (r[key] ?? texts.routes[key])({ me, url, body });
  };
  const tools = [];
  if (can(me, 'students.view_full')) tools.push({
    name: 'list_chavrutas', label: async input => (input.student_id ? `בודק את החברותות של ${(await nameOf(String(input.student_id))) ?? 'התלמיד'}` : 'בודק את החברותות'),
    description: 'החברותות לפי סדר (כל זוג פעם אחת, עם תווית אם יש). student_id: של תלמיד אחד. seder_id: סדר אחד. include_history: גם שהסתיימו ותלמידים שעזבו.',
    input_schema: { type: 'object', properties: { student_id: { type: 'string' }, seder_id: { type: 'string' }, include_history: { type: 'boolean' } } },
    run: async input => {
      const res = await call('GET /api/chavrutas', { query: { student: input.student_id, seder: input.seder_id, history: input.include_history ? 1 : undefined } });
      return { sedarim: res.sedarim, chavrutas: readable(res, { studentId: input.student_id ? String(input.student_id) : null }).slice(0, 300) };
    },
  });
  if (can(me, 'students.view_full') || can(me, 'attendance.mark')) tools.push({
    name: 'match_names', label: () => 'מזהה שמות',
    description: 'זיהוי תלמידים לפי שם כפי שנכתב (ראשי תיבות, קיצורים, כינויים, כתיב שונה, תעתיק לאנגלית). list: true = רשימה של כמה שמות. מחזיר מועמדים עם ציון ודאות.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, list: { type: 'boolean' } }, required: ['query'] },
    run: async input => {
      const students = await scopedStudents(db, me);
      return input.list ? parseNameList(String(input.query), students) : { candidates: matchName(String(input.query), students, { limit: 6 }) };
    },
  });
  if (!propose) return tools;
  if (can(me, 'students.edit')) tools.push({
    name: 'propose_chavruta', label: () => 'מכין חברותא לאישורך',
    description: 'הצעת הוספה של זוג חברותא בסדר (או שינוי התווית של זוג קיים). לא נשמר דבר עד שהמשתמש מאשר בכרטיס. seder_id מהסדרים של list_chavrutas.',
    input_schema: { type: 'object', properties: { seder_id: { type: 'string' }, student_id: { type: 'string' }, partner_id: { type: 'string' }, label: { type: 'string' } }, required: ['seder_id', 'student_id', 'partner_id'] },
    run: async input => {
      const res = await call('GET /api/chavrutas', { query: { student: String(input.student_id) } });
      const seder = res.sedarim.find(s => s.id === String(input.seder_id));
      if (!seder) throw new Error('סדר לא תקין');
      const body = { sederId: seder.id, studentId: String(input.student_id), partnerId: String(input.partner_id), label: input.label ? String(input.label).slice(0, 60) : null };
      if (body.studentId === body.partnerId) throw new Error('תלמיד לא יכול להיות החברותא של עצמו');
      return propose('chavruta', { route: 'POST /api/chavrutas/save', body },
        { title: 'חברותא', icon: 'users', to: `${(await nameOf(body.studentId)) ?? body.studentId} ו${(await nameOf(body.partnerId)) ?? body.partnerId}`,
          fields: [['סדר', seder.name], ...(body.label ? [['תווית', body.label]] : [])], confirm: 'מאשר ושומר' });
    },
  }, {
    name: 'propose_chavruta_remove', label: () => 'מכין הסרת חברותא לאישורך',
    description: 'הצעת הסרה של זוג חברותא (id מ־list_chavrutas). הזוג נשאר בהיסטוריה. לא נעשה דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { chavruta_id: { type: 'integer' } }, required: ['chavruta_id'] },
    run: async input => {
      const res = await call('GET /api/chavrutas', {});
      const pair = res.pairs.find(p => p.id === Number(input.chavruta_id));
      if (!pair) throw new Error('החברותא לא נמצאה');
      const seder = res.sedarim.find(s => s.id === pair.sederId);
      return propose('chavruta_remove', { route: 'POST /api/chavrutas/remove', body: { id: pair.id } },
        { title: 'הסרת חברותא', icon: 'users', to: `${(await nameOf(pair.a)) ?? pair.a} ו${(await nameOf(pair.b)) ?? pair.b}`, fields: [['סדר', seder?.name ?? pair.sederId], ...(pair.label ? [['תווית', pair.label]] : [])], confirm: 'מאשר ומסיר' });
    },
  });
  if (can(me, 'attendance.mark')) tools.push({
    name: 'propose_attendance_from_text', label: () => 'מכין רישום נוכחות מהרשימה לאישורך',
    description: `הצעת רישום נוכחות מרשימת שמות (כמו רשימה שמשגיח שולח בסמס). המערכת מפענחת את השמות ומציגה כרטיס עם מי שיירשם, מי כבר רשום, ומה לא זוהה; לא נרשם דבר עד שהמשתמש מאשר. ${TEXT_HELP} seder_id / date: במקום מה שכתוב בטקסט.`,
    input_schema: { type: 'object', properties: { text: { type: 'string' }, seder_id: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['text'] },
    run: async input => {
      const preview = await call('POST /api/attendance/text', { body: { text: String(input.text), sederId: input.seder_id || null, date: input.date || null, dryRun: true, channel: 'assistant' } });
      const fields = [['סדר', `${preview.seder.name} · ${hebrewDate(preview.date, { style: 'short' })}`]];
      const list = items => (items.length > 25 ? `${items.slice(0, 25).join(', ')} ועוד ${items.length - 25}` : items.join(', '));
      if (preview.marked.length) fields.push([`יירשמו (${preview.marked.length})`, list(preview.marked.map(m => `${m.name}${m.status === 'late' ? ` (איחור${m.lateMinutes != null ? ` ${m.lateMinutes} דק׳` : ''})` : ''}`))]);
      if (preview.already.length) fields.push(['כבר רשומים', list(preview.already.map(m => m.name))]);
      if (preview.ambiguous.length) fields.push(['לא בטוח מי', preview.ambiguous.map(a => `"${a.token}": ${a.candidates.slice(0, 3).map(c => c.name).join(' / ')}`).join('; ')]);
      if (preview.unknown.length) fields.push(['לא זוהו', preview.unknown.join(', ')]);
      if (preview.refused.length) fields.push(['לא יירשמו', preview.refused.map(x => `${x.name} (${x.reasonText})`).join(', ')]);
      if (!preview.marked.length) return { preview: preview.reply, note: 'אין את מי לרשום. הצג למשתמש את מה שלא זוהה ושאל למי התכוון.' };
      return propose('attendance_text', { route: 'POST /api/attendance/text', body: { text: String(input.text), sederId: preview.seder.id, date: preview.date, channel: 'assistant',
        studentIds: preview.marked.map(m => ({ studentId: m.studentId, status: m.status, lateMinutes: m.lateMinutes })) } },
      { title: 'רישום נוכחות מהרשימה', icon: 'checkCircle', to: `${preview.marked.length} תלמידים`, fields, confirm: 'מאשר ורושם' });
    },
  });
  return tools;
}
