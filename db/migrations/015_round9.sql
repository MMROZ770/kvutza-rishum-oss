-- סבב 9: כניסה בשם משתמש (בלי חובת מייל), תפקיד אחד "משגיח / רב כיתה", והגדרות שהמשגיח קובע לקבוצות שלו.

-- שם משתמש לכניסה עם סיסמה (בעברית או באנגלית). ייחודי בלי הבדל בין אותיות גדולות לקטנות.
ALTER TABLE users ADD COLUMN username text;
CREATE UNIQUE INDEX users_username_unique ON users (lower(username)) WHERE username IS NOT NULL AND deleted_at IS NULL;

-- רב כיתה ומשגיח הם עכשיו תפקיד אחד. מי שהיה רב כיתה נשאר מוגבל לקבוצות ולכיתות שהוגדרו לו.
UPDATE users SET scope_all = COALESCE(scope_all, false), role = 'mashgiach' WHERE role = 'rav_kita';

-- הגדרות לכל קבוצת רישום (NULL = כמו ההגדרה הכללית):
-- חובת הצהרה של הרושם, ומתי רישום נחשב איחור (דקות מתחילת הסדר; -1 = אף פעם).
ALTER TABLE registration_groups ADD COLUMN declaration_required boolean;
ALTER TABLE registration_groups ADD COLUMN late_after_minutes int CHECK (late_after_minutes BETWEEN -1 AND 600);
