-- סבב 9: אפליקציית האנדרואיד.
-- טאבלט של רושם נעול באפליקציה (מצב קיוסק). מנהל משחרר אותו ממסך הטאבלטים עד שעה מסוימת, או נועל אותו מחדש.
-- האפליקציה מדווחת מה היא (גרסה, דגם, נעולה או לא, כמה רישומים ממתינים) ומקבלת בתשובה אם היא משוחררת.
ALTER TABLE devices ADD COLUMN kiosk_released_until timestamptz;   -- ריק: נעול. אחרת: משוחרר עד הזמן הזה
ALTER TABLE devices ADD COLUMN kiosk_changed_by text;               -- מי שחרר או נעל לאחרונה
ALTER TABLE devices ADD COLUMN native_info jsonb;                   -- הדיווח האחרון של האפליקציה
ALTER TABLE devices ADD COLUMN native_seen_at timestamptz;          -- מתי האפליקציה דיווחה לאחרונה
