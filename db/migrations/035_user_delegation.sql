-- סבב 12: מי רשאי להוסיף אילו משתמשים, ואילו הרשאות הוא מוסמך לתת לאחרים
-- NULL = לפי התפקיד: אדמין הכל; מנהל כל התפקידים חוץ מאדמין, וכל הרשאה שיש לו; משגיח מוסיף רושמים, בלי הרשאות נוספות
ALTER TABLE users ADD COLUMN add_roles text[];
ALTER TABLE users ADD COLUMN grant_permissions text[];
