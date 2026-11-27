// שמות ההרשאות בעברית. משותף לדפדפן ולשרת (העוזר מסביר לכל משתמש לפי ההרשאות שלו).
export const PERMISSION_LABELS = {
  'users.create': 'הוספת משתמשים', 'users.manage': 'ניהול משתמשים', 'settings.manage': 'הגדרות מערכת',
  'students.view_full': 'צפייה בפרטים מלאים', 'students.edit': 'עריכת פרטי תלמיד', 'attendance.mark': 'רישום נוכחות',
  'attendance.fix_past': 'תיקון רישום מסדר קודם', 'attendance.sms': 'רישום נוכחות מרשימה בסמס או בוואטסאפ', 'approvals.create': 'יצירת אישורים', 'documents.external': 'מסמכים חיצוניים',
  'documents.internal': 'מסמכים פנימיים', 'grades.manage': 'ציונים', 'messages.send': 'שליחת הודעות', 'correspondence.view': 'צפייה בהתכתבות',
  export: 'ייצוא', 'audit.view': 'יומן פעולות', 'classification.change': 'שינוי סיווג פנימי/חיצוני', 'devices.manage': 'ניהול טאבלטים לרישום',
  'mail.view': 'צפייה בתיבת המייל', 'mail.send': 'שליחת מייל', 'sms.inbox': 'שיחות סמס נכנסות', 'smart.view': 'צפייה במעקב מכשירים חכמים',
  'smart.manage': 'עריכת מעקב מכשירים חכמים', 'ai.use': 'שימוש בעוזר ה־AI', 'ai.connect': 'חיבור Claude או ChatGPT לחשבון', 'ai.history_all': 'צפייה בשיחות ה־AI של כל המשתמשים', 'declaration.manage': 'הצהרת הרושם: הגדרות, חתימות וספירת רישומים', 'groups.settings': 'הגדרות לקבוצות שלו (הצהרה, חלון רישום, איחור)', 'lists.manage': 'ניהול רשימות (פנימיות, דגמים)', 'ui.defaults': 'קביעת ברירות מחדל של תצוגה לכולם',
  'events.manage': 'אסיפות ומבחנים: יצירה, מוזמנים, ציונים וסריקות',
  'students.create': 'הוספת תלמידים וייבוא', 'students.delete': 'מחיקת תלמידים (לסל המחזור)',
  'notes.add': 'הוספת הערה לתיק התלמיד', 'notes.view_internal': 'קריאת הערות פנימיות', 'notes.view_external': 'קריאת הערות חיצוניות',
  'tracking.manage': 'רשימות מעקב של כל המשגיחים (צפייה, עריכה ויצירה בשבילם)',
  'admissions.view': 'קבלת תלמידים: צפייה במועמדים ובתיקים שלהם',
  'admissions.grade': 'קבלת תלמידים: קביעת דרגה למועמד (א, ב, ג עם פלוס או מינוס)',
  'admissions.manage': 'קבלת תלמידים: ניהול מלא (החלטות, טפסים, תכתובת, התאמות, המשרד הגשמי)',
};
/** round 22: a test group (registration_groups.is_test) in a group filter says so, unless its name already does */
export const testGroupLabel = name => (/בדיקה/.test(name ?? '') ? name : `${name} (קבוצת בדיקה)`);
