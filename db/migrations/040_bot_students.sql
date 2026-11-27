-- סבב 11, ערוץ התלמידים כמו בבוט הישן: מכסות (שאלות חדשות / פניות למודל), פתיחה ועידוד בשאלה חדשה, משפט הפרטיות פעם אחת,
-- ושפה שהתלמיד ביקש (נשמרת גם לשיחות הבאות).

-- ביומן הבוט: על מה התשובה (attendance / approvals / refer / privacy / clarify / help / other / request), האם שאלת המשך,
-- האם הייתה פנייה למודל (נספרת במכסת הפניות), ובאיזו שפה נכתבה התשובה
ALTER TABLE bot_log ADD COLUMN kind text;
ALTER TABLE bot_log ADD COLUMN followup boolean;
ALTER TABLE bot_log ADD COLUMN ai boolean NOT NULL DEFAULT false;
ALTER TABLE bot_log ADD COLUMN lang text;
CREATE INDEX bot_log_student_idx ON bot_log (student_id, at DESC);

-- השפה שהתלמיד ביקש במפורש ("Write in English"); ריק = עברית / שפת השאלה
CREATE TABLE bot_prefs (
  student_id  text PRIMARY KEY,
  language    text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
