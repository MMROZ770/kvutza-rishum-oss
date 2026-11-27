-- סבב 10 (נתונים): ציונים באזור האישי, והיסטוריית השיחות עם עוזר ה־AI.

-- מבחן: האם הציונים מוצגים להורים באזור האישי (GET /api/v1/grades). ברירת מחדל: כן.
-- כבוי = הציונים של המבחן הזה נשארים בתוך המערכת (למשל עד שכל הציונים נבדקו).
ALTER TABLE events ADD COLUMN grades_to_parents boolean NOT NULL DEFAULT true;

-- היסטוריית השיחות: רשימה לפי משתמש ולפי תאריך (מנהל ואדמין רואים את כולם), ומחיקה לפי תקופת השמירה
CREATE INDEX ai_conversations_user_updated_idx ON ai_conversations (user_id, updated_at DESC);
CREATE INDEX ai_conversations_updated_idx ON ai_conversations (updated_at DESC);
