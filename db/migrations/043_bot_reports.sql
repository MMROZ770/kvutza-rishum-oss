-- סבב 11, ערוץ הרבנים (חבילות P5 ו־P6): זיכרון השיחה ותשובות ארוכות בחלקים.
-- ctx: מה שהשיחה זוכרת אחרי התשובה, בלי שמות: התלמידים שנזכרו (מזהים), הרשימה האחרונה (הכלי, הקלט ומזהי התלמידים),
--      ומצב החלקים של תשובה ארוכה ({ total, status: ['sent' | 'pending' | 'queued' | 'unknown', ...] }).
-- parts_enc: החלקים עצמם ([1/N] ...), מוצפנים כמו out_enc, כדי ש"המשך" ו"שלח שוב חלק N" ישלחו בדיוק את מה שנערך.
ALTER TABLE bot_log ADD COLUMN ctx jsonb;
ALTER TABLE bot_log ADD COLUMN parts_enc text;
