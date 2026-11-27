-- משתמשים: היקף גישה לכל תפקיד, כמה כתובות מייל ומספרי טלפון, החלפת סיסמה ומחיקה.
-- מייל: מצב "נקרא" נשמר גם במערכת. איחור אוטומטי: אפשר לקבוע "אף פעם".

-- היקף הגישה: כל התלמידים, או רק הקבוצות והכיתות שנבחרו למשתמש. אפשר לקבוע לכל משתמש, בכל תפקיד.
-- NULL = default of the role (registrar and class rabbi: limited; everyone else: all students)
ALTER TABLE users ADD COLUMN scope_all boolean;

-- כתובות ומספרים נוספים (מעבר לראשיים). כניסה בקוד אפשרית עם כל אחד מהם.
ALTER TABLE users ADD COLUMN extra_emails text[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN extra_phones text[] NOT NULL DEFAULT '{}';

-- סיסמה: חובת החלפה בכניסה הראשונה, וחסימת החלפה עצמית.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN can_change_password boolean NOT NULL DEFAULT true;

-- מחיקת משתמש: השורה נשארת (כדי שהיומנים והרישומים הישנים ימשיכו להציג מי עשה מה), אבל הוא לא מופיע ולא יכול להיכנס,
-- והמייל והטלפון שלו משתחררים לשימוש חוזר.
ALTER TABLE users ADD COLUMN deleted_at timestamptz;

-- איחור אוטומטי: -1 = אף פעם (לחיצה תמיד רושמת "נוכח")
ALTER TABLE sedarim DROP CONSTRAINT IF EXISTS sedarim_late_after_minutes_check;
ALTER TABLE sedarim ADD CONSTRAINT sedarim_late_after_minutes_check CHECK (late_after_minutes BETWEEN -1 AND 600);

-- שרשורי מייל שנפתחו במערכת. נשמר גם כאן, כדי שהסימון יהיה מיידי ולא תלוי בתשובה של Gmail.
CREATE TABLE mail_read (
  account   text NOT NULL,
  thread_id text NOT NULL,
  read_at   timestamptz NOT NULL DEFAULT now(),
  read_by   text,
  PRIMARY KEY (account, thread_id)
);
