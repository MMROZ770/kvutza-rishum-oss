-- סבב 9: בקשות לפעולה דרך הבוט, שממתינות לתשובה בקוד של שלוש ספרות.
-- תלמיד או הורה מבקשים בהודעה אישור או תיקון רישום: הבקשה נשלחת למשגיחים של הקבוצה, והראשון שעונה בקוד קובע.
-- איש צוות שמבקש מהבוט פעולה בעצמו מקבל גם הוא קוד (במקום "כן" בתוך חצי שעה). בקשה פתוחה תקפה שלושה ימים.
CREATE TABLE bot_requests (
  id            bigserial PRIMARY KEY,
  root_id       bigint,                            -- הבקשה המקורית (תיקון של משגיח הוא שורה חדשה עם אותו root_id)
  parent_id     bigint,                            -- השורה שהתיקון מתקן
  origin        text NOT NULL CHECK (origin IN ('student','staff')),   -- student = תלמיד או הורה ביקשו · staff = איש צוות ביקש בעצמו
  channel       text NOT NULL,                     -- הערוץ שבו הגיעה הבקשה: sms / whatsapp / email / test
  phone         text,                              -- המספר של מי שביקש
  who           text,                              -- student / father / mother / parents / staff
  student_id    text,
  requested_by  text,                              -- איש הצוות שביקש (בבקשה של צוות)
  body_enc      text,                              -- נוסח ההודעה המקורית, מוצפן
  action        jsonb NOT NULL,                    -- ההצעה אחרי בדיקה: { type: approval|attendance|note, studentId, ... }
  summary       text NOT NULL,
  code          text NOT NULL,                     -- שלוש ספרות, שונה מכל בקשה פתוחה (ומכל בקשה מהימים האחרונים) של אותו נמען
  recipients    text[] NOT NULL DEFAULT '{}',      -- מי קיבל את הבקשה ורשאי לענות עליה בקוד
  deliveries    jsonb NOT NULL DEFAULT '{}',       -- { userId: { email|sms|whatsapp: sent|failed } }
  notify_sender boolean NOT NULL DEFAULT false,    -- האם לעדכן את המבקש כשהבקשה מאושרת (לפי מצב הבוט: בדיקה או באוויר)
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed','failed','expired','closed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  decided_at    timestamptz,
  decided_by    text,
  decided_via   text,                              -- sms / whatsapp / email / app / test
  result        text
);
CREATE INDEX bot_requests_open_idx ON bot_requests (status, expires_at);
CREATE INDEX bot_requests_root_idx ON bot_requests (root_id);
-- מיילים שכבר נבדקו (תשובות של משגיחים עם קוד), כדי שכל תשובה תטופל פעם אחת בלבד
CREATE TABLE bot_mail_seen (
  message_id  text PRIMARY KEY,
  seen_at     timestamptz NOT NULL DEFAULT now()
);
