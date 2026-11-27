// הזנת ציונים: בדיקת ציון, הדבקה מאקסל וייבוא מגיליון. בלי DOM, כדי שאפשר יהיה לבדוק ב־node.
// הטבלה עצמה (מסך המבחן) ב־public/screens/grades-grid.mjs.
import { expandName } from './names.mjs';

/**
 * ציון שהוקלד: ריק = מחיקת הציון. מקבל גם פסיק עשרוני (87,5) ורווחים.
 * @returns {{ value: number|null, error: string|null }}
 */
export function parseGrade(raw, max = 100) {
  const text = String(raw ?? '').trim().replace(/\s+/g, '').replace(',', '.').replace(/%$/, '');
  if (!text) return { value: null, error: null };
  if (!/^\d+(\.\d+)?$/.test(text)) return { value: null, error: 'לא מספר' };
  const value = Number(text);
  if (value < 0 || value > max) return { value: null, error: `בין 0 ל־${max}` };
  return { value: Math.round(value * 100) / 100, error: null };
}

/** טקסט שהודבק (מאקסל, גוגל שיטס או טקסט): שורות ותאים (טאב). שורה ריקה בסוף מושמטת. */
export function pasteRows(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines.map(l => l.split('\t').map(c => c.trim()));
}

const norm = t => expandName(String(t ?? '').replace(/[_\-+.,]+/g, ' '));
const codeOf = t => String(t ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]*)0+(\d)/, '$1$2');

/**
 * מי התלמיד שבתא: לפי מספר התלמיד (או המזהה), ואחרת לפי השם (משפחה + פרטי, בכל סדר, גם עם קיצורים).
 * students: [{ id, studentNo?, name, fullName?, lastName?, firstName? }]
 * @returns {string|null} מזהה התלמיד, אם נמצא אחד בלבד
 */
export function findStudent(cell, students) {
  const raw = String(cell ?? '').trim();
  if (!raw) return null;
  const code = codeOf(raw);
  if (code) {
    const byCode = students.filter(s => [s.studentNo, s.id].some(c => c && codeOf(c) === code));
    if (byCode.length === 1) return byCode[0].id;
  }
  const words = new Set(norm(raw).split(' ').filter(Boolean));
  if (!words.size) return null;
  const has = text => { const w = norm(text).split(' ').filter(Boolean); return w.length > 0 && w.every(x => words.has(x)); };
  const forms = s => [s.name, s.fullName, s.lastName && s.firstName ? `${s.lastName} ${s.firstName}` : null].filter(Boolean);
  // כל המילים של אחת מצורות השם נמצאות בתא, וגם התא לא ארוך מהשם ביותר ממילה (כדי ש"כהן" לבד לא יתאים ל"כהן משה")
  const hits = students.filter(s => forms(s).some(f => has(f) && words.size <= norm(f).split(' ').filter(Boolean).length + 1));
  if (hits.length === 1) return hits[0].id;
  // התא קצר מהשם (רק משפחה ופרטי מקוצר): כל מילות התא בשם, ותלמיד אחד בלבד
  const inName = students.filter(s => forms(s).some(f => { const fw = new Set(norm(f).split(' ')); return [...words].every(w => fw.has(w)); }));
  return inName.length === 1 ? inName[0].id : null;
}

const numeric = v => /^\s*\d+([.,]\d+)?\s*%?\s*$/.test(String(v ?? ''));

/**
 * באיזו עמודה התלמיד ובאיזו הציון, בטבלה שהודבקה או יובאה. שורת כותרת (בלי ציון מספרי) מזוהה ומדולגת.
 * @returns {{ who: number, grade: number, header: boolean }}
 */
export function guessColumns(rows, students) {
  const width = Math.max(0, ...rows.map(r => r.length));
  const sample = rows.slice(0, 200);
  let grade = -1, gradeScore = 0, who = -1, whoScore = 0;
  for (let c = 0; c < width; c++) {
    const n = sample.filter(r => numeric(r[c])).length;
    const m = sample.filter(r => findStudent(r[c], students)).length;
    if (m > whoScore) { whoScore = m; who = c; }
    if (n > gradeScore && c !== who) { gradeScore = n; grade = c; }
  }
  // עמודת התלמיד יכולה להיות מספרית (מספר תלמיד): אם נבחרה גם כעמודת ציון, מחפשים עמודת ציון אחרת
  if (grade === who || grade < 0) {
    grade = -1; gradeScore = 0;
    for (let c = 0; c < width; c++) { if (c === who) continue; const n = sample.filter(r => numeric(r[c])).length; if (n > gradeScore) { gradeScore = n; grade = c; } }
  }
  const header = rows.length > 1 && grade >= 0 && !numeric(rows[0][grade]) && !findStudent(rows[0][who], students);
  return { who, grade, header };
}

/**
 * מה עושים עם טקסט שהודבק בשדה ציון:
 * - עמודה אחת: ממלאים מהשורה הנוכחית ומטה, לפי הסדר שמוצג (כמו באקסל).
 * - שתי עמודות או יותר (שם או מספר תלמיד + ציון): כל ציון הולך לתלמיד שלו, בלי קשר לסדר.
 * order: מזהי התלמידים לפי הסדר שבמסך. startIndex: השורה שבה הודבק.
 * @returns {{ mode: 'down'|'match'|'single', items: { studentId: string, raw: string }[], unmatched: string[] }}
 */
export function planPaste(text, order, startIndex, students) {
  const rows = pasteRows(text);
  if (!rows.length) return { mode: 'single', items: [], unmatched: [] };
  const multi = rows.some(r => r.length > 1);
  if (!multi) {
    if (rows.length === 1) return { mode: 'single', items: [{ studentId: order[startIndex], raw: rows[0][0] }], unmatched: [] };
    const items = rows.map((r, i) => ({ studentId: order[startIndex + i], raw: r[0] })).filter(x => x.studentId);
    return { mode: 'down', items, unmatched: rows.length > items.length ? [`${rows.length - items.length} שורות מעבר לסוף הרשימה`] : [] };
  }
  const { who, grade, header } = guessColumns(rows, students);
  if (who < 0 || grade < 0) return { mode: 'match', items: [], unmatched: rows.map(r => r.join(' ')) };
  const items = [], unmatched = [];
  for (const r of header ? rows.slice(1) : rows) {
    if (!r.some(Boolean)) continue;
    const id = findStudent(r[who], students);
    if (id) items.push({ studentId: id, raw: r[grade] ?? '' }); else unmatched.push(r[who] || r.join(' '));
  }
  return { mode: 'match', items, unmatched };
}

/** סיכום הציונים של מבחן: כמה נבדקו, ממוצע, הנמוך והגבוה */
export function gradeStats(values, max = 100) {
  const list = values.filter(v => v != null && Number.isFinite(Number(v))).map(Number);
  if (!list.length) return { count: 0, avg: null, min: null, max: null, pct: null };
  const sum = list.reduce((a, b) => a + b, 0);
  const avg = Math.round((sum / list.length) * 10) / 10;
  return { count: list.length, avg, min: Math.min(...list), max: Math.max(...list), pct: Math.round((avg / max) * 100) };
}
