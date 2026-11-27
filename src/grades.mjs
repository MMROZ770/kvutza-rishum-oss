// ציונים במבחנים: הנתונים למסד התלמידים (שדה לכל מבחן, ציון אחרון, ממוצע) וקריאת גיליון לייבוא ציונים.
// הציונים עצמם נשמרים במבחן (event_invitees.grade, src/events.mjs: POST /api/events/grade), ושם גם כל בדיקות ההרשאה לכתיבה.
// לאזור האישי: GET /api/v1/grades ב־src/integration.mjs (רק מבחנים שהציונים שלהם מוצגים להורים).
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope } from './staff.mjs';
import { testsParam } from './test-groups.mjs';
import { unzipEntry } from './attachments.mjs';
import { parseCsv } from './import-smart.mjs';
import { hebrewDate } from '../public/hebrew.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const MAX_SHEET_BYTES = 8_000_000;
const MAX_ROWS = 5000;

const xmlText = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const colIndex = ref => { let n = 0; for (const ch of String(ref).replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** הגיליון הראשון של קובץ אקסל (xlsx), כטבלה של מחרוזות */
export function xlsxRows(buffer) {
  const shared = [];
  const ss = unzipEntry(buffer, 'xl/sharedStrings.xml');
  if (ss) for (const m of ss.toString('utf8').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(xmlText([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  // הגיליון הראשון לפי סדר החוברת (בדרך כלל sheet1.xml)
  let path = 'xl/worksheets/sheet1.xml';
  const wb = unzipEntry(buffer, 'xl/workbook.xml')?.toString('utf8');
  const rels = unzipEntry(buffer, 'xl/_rels/workbook.xml.rels')?.toString('utf8');
  const rid = wb && /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)?.[1];
  const target = rid && rels && new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels)?.[1];
  if (target) path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  const sheet = unzipEntry(buffer, path) ?? unzipEntry(buffer, 'xl/worksheets/sheet1.xml');
  if (!sheet) return null;
  const rows = [];
  for (const r of sheet.toString('utf8').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]; const inner = c[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? xmlText(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '') : v != null ? xmlText(v) : '';
      const i = ref ? colIndex(ref) : row.length;
      while (row.length < i) row.push('');
      row[i] = String(value).trim();
    }
    rows.push(row);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

export function gradeRoutes({ db }) {
  return {
    /**
     * הציונים למסד התלמידים: המבחנים שנבדקו (עד 200 האחרונים) והציונים של התלמידים שבהיקף של המשתמש.
     * { exams: [{ id, title, date, hebrewDate, maxGrade, graded }], grades: [{ studentId, examId, grade }] }
     * round 22: a test group's students only when picked (?tests=group, as the students list's filter), or one student asked
     * for by id (?student=id: only his grades, test group or not). Otherwise they are not in the grades nor in "graded".
     */
    'GET /api/grades/summary': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.view_full') && !can(me, 'grades.manage') && !can(me, 'events.manage')) throw fail(403, 'אין הרשאה');
      const one = url?.searchParams?.get('student') || null;
      const scope = one ? [(await studentInScope(db, me, one))?.id].filter(Boolean)
        : [...new Set((await studentsInScope(db, me, { tests: testsParam(url) })).map(s => s.id))];
      const rows = (await db.query(`SELECT e.id, e.title, e.on_date::text AS day, e.max_grade, i.student_id, i.grade
        FROM events e JOIN event_invitees i ON i.event_id = e.id
        WHERE e.kind = 'exam' AND e.deleted_at IS NULL AND e.cancelled_at IS NULL AND i.removed_at IS NULL AND i.grade IS NOT NULL AND i.student_id = ANY($1)
        ORDER BY e.on_date DESC, e.id`, [scope])).rows;
      const exams = new Map();
      const grades = [];
      for (const r of rows) {
        if (!exams.has(r.id)) {
          if (exams.size >= 200) continue;
          exams.set(r.id, { id: r.id, title: r.title, date: r.day, hebrewDate: hebrewDate(r.day), maxGrade: r.max_grade == null ? 100 : Number(r.max_grade), graded: 0 });
        }
        exams.get(r.id).graded++;
        grades.push({ studentId: r.student_id, examId: r.id, grade: Number(r.grade) });
      }
      return { exams: [...exams.values()], grades };
    },

    /** קריאת גיליון לייבוא ציונים: קובץ אקסל (xlsx) או CSV. מחזיר את השורות; ההתאמה לתלמידים נעשית בדפדפן, עם אפשרות לתקן. */
    'POST /api/grades/sheet': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'grades.manage') && !can(me, 'events.manage')) throw fail(403, 'אין הרשאה');
      const m = /^data:([a-z0-9.+/-]*);base64,([A-Za-z0-9+/=]+)$/i.exec(String(body.dataUrl ?? ''));
      if (!m) throw fail(400, 'הקובץ לא נקרא. אפשר להעלות קובץ אקסל (xlsx) או CSV.');
      const bytes = Buffer.from(m[2], 'base64');
      if (!bytes.length || bytes.length > MAX_SHEET_BYTES) throw fail(413, 'הקובץ גדול מדי (עד 8MB)');
      const name = String(body.fileName ?? '').toLowerCase();
      let rows = null;
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        try { rows = xlsxRows(bytes); } catch { rows = null; }
        if (!rows) throw fail(400, 'לא הצלחנו לקרוא את קובץ האקסל. אפשר לשמור אותו כ־CSV ולנסות שוב, או להעתיק את העמודות ולהדביק בטבלה.');
      } else if (name.endsWith('.xls')) {
        throw fail(400, 'קובץ אקסל ישן (xls) לא נתמך. שמרו אותו כ־xlsx או CSV, או העתיקו את העמודות והדביקו בטבלה.');
      } else {
        const text = bytes.toString('utf8');
        rows = text.includes('\t') && !text.includes(',') ? text.replace(/\r/g, '').split('\n').map(l => l.split('\t')) : parseCsv(text);
      }
      rows = rows.slice(0, MAX_ROWS).map(r => r.slice(0, 30).map(c => String(c ?? '').trim().slice(0, 200))).filter(r => r.some(Boolean));
      if (!rows.length) throw fail(400, 'הגיליון ריק');
      return { rows };
    },
  };
}
