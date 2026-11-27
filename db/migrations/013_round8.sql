-- סבב 8 (19 בנובמבר 2026)
-- משתמש לא נדרש להחליף סיסמה בכניסה הראשונה (החלטת המשתמש); אפשר להחליף מתי שרוצים מההגדרות
UPDATE users SET must_change_password = false;

-- אישור יכול לכלול יותר מסיבה אחת: הראשונה ב־reason (כמו קודם), והנוספות כאן
ALTER TABLE approvals ADD COLUMN extra_reasons text[];
