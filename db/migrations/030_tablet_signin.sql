-- סבב 11: כניסת רושמים בטאבלטים של האפליקציה, בקוד רושם.
-- לכל רושם חשבון פרטי וקוד רושם קצר (4 עד 6 ספרות). המנהל קובע אותו (משתמשים והרשאות), והרושם יכול להחליף אותו.
-- כל טאבלט מנוהל מקבל מהשרת את רשימת הרושמים (רק גיבוב הקוד, לא הקוד) וחיבור קבוע לכל אחד מהם, קשור לאותו טאבלט.
-- במסך "מי רושם עכשיו?" בוחרים שם ומקלידים את הקוד, בכל טאבלט וגם בלי אינטרנט. כל רישום נחתם בחיבור של הרושם עצמו.
-- רושם שהושבת או שהקוד שלו נמחק יוצא מכל הטאבלטים בדיווח הבא שלהם. מדיניות הכניסה ברשת נשמרת בהגדרות (signin_policy).
ALTER TABLE users ADD COLUMN tablet_pin jsonb;               -- { salt, iterations, hash }: גיבוב קוד הרושם; ריק = לא מופיע בטאבלטים
ALTER TABLE users ADD COLUMN tablet_pin_at timestamptz;      -- מתי נקבע הקוד (טאבלט שמחזיק גיבוב ישן מקבל את החדש)

CREATE TABLE tablet_logins (                                 -- רושם בטאבלט: החיבור שהטאבלט מחזיק בשבילו
  id              text PRIMARY KEY,
  device_id       text NOT NULL REFERENCES devices(id),
  user_id         text NOT NULL REFERENCES users(id),
  session_id      text NOT NULL REFERENCES sessions(id),     -- הרישומים שלו מהטאבלט הזה נחתמים בחיבור הזה
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,                               -- הוסר מהטאבלט (הקוד נמחק, המשתמש הושבת, הטאבלט איבד את החיבור)
  revoked_by      text
);
CREATE INDEX tablet_logins_device ON tablet_logins (device_id) WHERE revoked_at IS NULL;

-- רק טאבלט שאושר לרושמים מקבל את רשימת הרושמים (רושם שרשם את הדפדפן שלו לא יקבל את החיבורים של כולם):
-- טאבלט שמנהל מכשירים רשם מאושר מיד; כל טאבלט אחר מנהל מאשר במסך הטאבלטים. טאבלטים קיימים: לפי מי שרשם אותם.
ALTER TABLE devices ADD COLUMN registrars_approved boolean NOT NULL DEFAULT false;
UPDATE devices SET registrars_approved = true WHERE enrolled_by IN (SELECT id FROM users WHERE role IN ('admin', 'manager'));

-- מפתח הדיווח של האפליקציה: זוג מפתחות ב־Keystore של הטאבלט (הפרטי לא יוצא ממנו). הדף קושר אותו למכשיר בחתימה במפתח
-- המכשיר, ומאז השרת מקבל מהטאבלט רק דיווח חתום: אף אחד אחר לא יכול לדווח בשמו או לקבל את התשובה (גיבוב קוד השחרור).
ALTER TABLE devices ADD COLUMN native_key jsonb;              -- JWK ציבורי (EC P-256)
ALTER TABLE devices ADD COLUMN native_key_at timestamptz;
