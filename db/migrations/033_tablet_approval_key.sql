-- סבב 12: אישור טאבלט לרושמים קשור למפתח הדיווח שהיה לטאבלט ברגע האישור. מפתח אחר (התקנה מחדש, או דפדפן שמתחזה
-- לטאבלט) צריך אישור חדש של מנהל. בקשת רשימת הרושמים חתומה בזמן, ובקשה ישנה או חוזרת נדחית.
ALTER TABLE devices ADD COLUMN registrars_key text;           -- x של מפתח הדיווח שאושר
ALTER TABLE devices ADD COLUMN provision_ts bigint;           -- הזמן שבבקשת הרשימה האחרונה שהתקבלה
UPDATE devices SET registrars_key = native_key->>'x' WHERE registrars_approved AND native_key IS NOT NULL;
