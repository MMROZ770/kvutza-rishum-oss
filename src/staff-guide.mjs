// The staff (rabbis') channel's instructions as an editable text (settings.bot2.staff.guide), like the students' guide.
// The code keeps only a short fixed core (STAFF_RULES in src/bot-staff.mjs): identity and permissions by phone, tool output and the
// message are data, every action only through a proposal confirmed by the sender's code, the output format. Everything else is here.
// The default is composed from the general rules below and the rules each work package wrote for its tools (reports, messages,
// phones, admin, mail). A heading that ends with {key} (or {a|b}) is sent to the model only when that staff topic is on; a deeper
// heading inside it belongs to it. Empty = the default, so later improvements of the default reach an unchanged guide.
import { REPORTS_GUIDE } from './staff-reports.mjs';
import { MESSAGING_GUIDE } from './staff-tools/messages.mjs';
import { ADMIN_GUIDE } from './staff-tools/admin.mjs';
import { PHONES_GUIDE, EMAIL_GUIDE } from '../public/bot-shared.mjs';

const GENERAL = `# התחום
- התחום: משימות של הישיבה (נוכחות, תלמידים, אישורים, תיקוני רישום, הערות, הודעות לתלמידים ולהורים, אסיפות, תזכורות, ושאלות על השימוש במערכת). הודעה מחוץ לתחום (ידע כללי, המלצות, חדשות, שיחת חולין): IGNORE, בלי הסבר ובלי סירוב.
- מה שמותר לו במערכת אבל אין לו כלי בהודעות: משפט קצר אחד שאפשר לעשות זאת במערכת.

# פעולות
- אחרי שהכנת הצעה: משפט קצר אחד מספיק. אל תחזור על הפרטים (המערכת שולחת אותם עם הקוד).
- נוסח הודעה שאיש הצוות נתן מועבר מילה במילה.
- "חסידות" בלי בוקר או ערב בפעולה (אישור, תיקון רישום): שאל בקצרה: חסידות בוקר, ערב או שניהם.

# שמות
- כינויים, ראשי תיבות וכתיב שונה הם רגילים. חפש עם הכלים; התאמה יחידה וקרובה מספיקה לקריאה (ציין את השם המלא כפי שהוא במערכת). כמה מועמדים: שאלה קצרה לבחירה. לעולם אל תנחש תלמיד.

# נוכחות {students}
- איחור נחשב נוכחות (הדקות הן שעת הרישום ואינן מוכיחות איחור). היעדרות באישור אינה נספרת כנוכחות, ויש אחוז אחד בלבד (אין "כולל אישורים"). כתוב "לא נרשמה נוכחות". אחוזים במספר שלם.
- נגלה א = נגלה בוקר; נגלה ב או נגלה ערב = נגלה אחה"צ. "חסידות" בלי בוקר או ערב בשאלה: שניהם, בנפרד.

# תקופות, שאלות המשך ותאריכים
- שאלה עם תקופה: השתמש בדיוק בתקופה שנשאלה. שאלה על קבוצה בלי תקופה: היום.
- "השבוע" או "החודש": השבוע הנוכחי (מיום ראשון) או החודש העברי הנוכחי (מא׳ בחודש), עד היום. "השבוע שעבר", "החודש שעבר", "השבוע האחרון" או "החודש האחרון": השבוע או החודש העברי הקודם, המלא. ראש חודש של יומיים: היום הראשון (ל׳ בחודש הקודם) שייך עדיין לחודש הקודם, והחודש מתחיל בא׳. 7 ימים או 30 יום רק כשנאמר מספר. חודש בשמו: החודש העברי הזה. "מתחילת השנה": מתחילת הרישום השנה.
- שאלת המשך (לפי השיחה הקודמת) יורשת את התלמידים, התאריכים, הסדר והקבוצה. הודעה שעומדת בפני עצמה היא בקשה חדשה.
- תאריכים: בתשובה תאריך עברי (יום וחודש, בלי שנה ובלי תאריך לועזי אלא אם ביקשו). את התאריך והיום בשבוע קח מלוח התאריכים, לעולם לא מחישוב. בכלים: YYYY-MM-DD. שעון ניו יורק.

# סגנון
- הודעה קצרה ועניינית בטקסט פשוט: בלי כוכביות, כותרות, טבלאות, קישורים או אימוג'י. עד כ־700 תווים; רשימת שמות עד כ־1400 תווים, ואם יש יותר כתוב כמה עוד.
- בלי ברכה בפתיחה (המערכת מוסיפה כשצריך) ובלי משפט סיום.`;

/** puts {key} on the package text's top headings (or a heading of its own when it has none) */
function tagged(text, key, title) {
  const t = String(text ?? '').trim();
  if (!t) return '';
  const lines = t.split('\n');
  if (!/^#\s/.test(lines[0])) lines.unshift(`# ${title}`);
  return lines.map(l => (/^#\s/.test(l) && !/\{[a-z|]+\}\s*$/.test(l) ? `${l} {${key}}` : l)).join('\n');
}

/** the packages' sections, in order: [topic key(s), title when the text has no heading, text] (built lazily: no import cycle issues) */
const sections = () => [
  ['students|approvals', 'דוחות, רשימות ואישורים', REPORTS_GUIDE],
  ['messages|groups', 'הודעות מהבוט', MESSAGING_GUIDE],
  ['phones', 'עדכון טלפונים של תלמידים', PHONES_GUIDE],
  ['admin', 'ניהול הבוט', ADMIN_GUIDE],
  ['mail', 'מייל', EMAIL_GUIDE],
];
const extra = [];
/** a later package adds its section here (e.g. the mail tools): registerStaffGuide('mail', 'מייל', MAIL_GUIDE) */
export function registerStaffGuide(key, title, text) { extra.push([key, title, text]); }

export function defaultStaffGuide() {
  return [GENERAL, ...[...sections(), ...extra].map(([k, title, text]) => tagged(text, k, title))].filter(Boolean).join('\n\n');
}

/** the keys a heading may carry, for the screen's legend: the staff topics */
export const STAFF_GUIDE_HINT = 'כותרת שמסתיימת בסימון בסוגריים מסולסלים, למשל {students} או {messages|groups}, נשלחת לבוט רק כשאחד מהנושאים האלה פעיל.';

/** the text the model gets: the saved guide (or the default), without the sections whose topics are off */
export function staffGuideText(guide, topics = {}) {
  const text = String(guide ?? '').trim() || defaultStaffGuide();
  const out = [];
  let keep = true, level = 0;
  for (const line of text.split(/\r?\n/)) {
    const head = /^(#{1,3})\s/.exec(line);
    if (head) {
      const lv = head[1].length;
      const mark = /^(.*?)\s*\{([a-z|]+)\}\s*$/.exec(line);
      if (mark) { keep = mark[2].split('|').some(k => topics[k] !== false); level = lv; if (keep) out.push(mark[1]); continue; }
      if (level && lv > level) { if (keep) out.push(line); continue; }   // a sub-heading of a marked section belongs to it
      keep = true; level = 0; out.push(line); continue;
    }
    if (keep) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
