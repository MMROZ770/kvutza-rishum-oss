-- פעולות שעוזר ה־AI מציע (שליחת הודעה, מתן אישור, תיקון רישום, הערה).
-- העוזר לא מבצע שום דבר בעצמו: הפעולה נשמרת כאן כ"ממתינה", מוצגת למשתמש ככרטיס עם הפרטים המדויקים,
-- ומתבצעת רק אחרי שהמשתמש אישר אותה, בהרשאות שלו. הפרטים (כולל נוסח ההודעה) שמורים מוצפנים.
CREATE TABLE ai_actions (
  id              bigserial PRIMARY KEY,
  conversation_id text NOT NULL,
  user_id         text NOT NULL REFERENCES users(id),
  kind            text NOT NULL,                             -- message / approval / attendance / note
  data_enc        text NOT NULL,                             -- מה יבוצע ומה מוצג בכרטיס
  client_key      uuid NOT NULL DEFAULT gen_random_uuid(),   -- מפתח חד־פעמי: אישור כפול לא שולח פעמיים
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'declined', 'failed')),
  result          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);
CREATE INDEX ai_actions_conversation ON ai_actions (conversation_id);
