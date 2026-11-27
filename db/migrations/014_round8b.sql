-- סבב 8, המשך (מיגרציה 013 כבר רצה בשרת עם החלק הראשון בלבד; כל השאר כאן)
-- ===== הצהרת רושם לכל קבוצת רישום =====
-- כל הצהרה חלה על קבוצת רישום אחת (הרושם בוחר; ברירת המחדל: הקבוצה שרשם בה). NULL = הצהרה ישנה, חלה על כל הקבוצות.
ALTER TABLE seder_declarations ADD COLUMN group_id text;
-- אישור בדיעבד של רישום בלי הצהרה (אדמין, מנהל או משגיח): הסדר נספר כאילו נחתמה הצהרה. group_id '*' = כל הקבוצות
CREATE TABLE declaration_waivers (
  seder_id    text NOT NULL REFERENCES sedarim(id),
  on_date     date NOT NULL,
  group_id    text NOT NULL,
  approved_by text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  note        text,
  PRIMARY KEY (seder_id, on_date, group_id)
);
CREATE TRIGGER waivers_log_ins AFTER INSERT ON declaration_waivers REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_insert();
CREATE TRIGGER waivers_log_del AFTER DELETE ON declaration_waivers REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_delete();
-- סף ההצהרה לכל קבוצה (כמה נוכחים צריך לפני שאפשר להצהיר). NULL = כמו הסף של "התקיים רישום" של אותה קבוצה
ALTER TABLE registration_groups ADD COLUMN declaration_threshold integer;

-- ===== גיליונות Google שהמערכת יצרה: רשימה, ומי שותף בכל אחד (לניהול השיתוף מתוך המערכת) =====
CREATE TABLE shared_sheets (
  id          text PRIMARY KEY,                  -- מזהה הגיליון ב־Google
  title       text NOT NULL,
  url         text NOT NULL,
  kind        text NOT NULL DEFAULT 'export',    -- export = ייצוא · live = הגיליון החי
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  shares      jsonb NOT NULL DEFAULT '[]',       -- [{ email, role, name }] כפי שנראה ב־Google בפעם האחרונה
  link_role   text,                              -- reader / commenter / writer = כל מי שיש לו את הקישור · NULL = לא
  archived_at timestamptz
);

-- ===== שליחה לרבים: וואטסאפ, מייל בעותק מוסתר, עותקים =====
ALTER TABLE messages ADD COLUMN email_mode text;              -- personal (ברירת מחדל: מייל נפרד לכל אחד) / bcc (מייל אחד, כולם בעותק מוסתר)
ALTER TABLE messages ADD COLUMN email_cc text[];              -- כתובות שמקבלות עותק של כל מייל
ALTER TABLE messages ADD COLUMN wa jsonb;                     -- { template, language, params } לוואטסאפ
ALTER TABLE message_recipients ADD COLUMN cc text[];          -- עותק אישי (למשל התלמיד, כשהמייל להורים)
ALTER TABLE message_recipients DROP CONSTRAINT IF EXISTS message_recipients_channel_check;
ALTER TABLE message_recipients ADD CONSTRAINT message_recipients_channel_check CHECK (channel IN ('sms','email','whatsapp'));
ALTER TABLE message_recipients DROP CONSTRAINT IF EXISTS message_recipients_status_check;
ALTER TABLE message_recipients ADD CONSTRAINT message_recipients_status_check CHECK (status IN ('queued','sent','failed','uncertain','skipped','waiting'));

-- ===== תזכורת על מייל: כמה ערוצים יחד, לאילו כתובות, ומה לצרף =====
ALTER TABLE mail_reminders ADD COLUMN channels text[];        -- email / sms / whatsapp (במערכת: תמיד)
ALTER TABLE mail_reminders ADD COLUMN targets jsonb;          -- { email: [...], sms: [...], whatsapp: [...] }
ALTER TABLE mail_reminders ADD COLUMN content text NOT NULL DEFAULT 'full';   -- full = כל הנוסח · brief = נושא ושולח

-- ===== הבוט: פעולות שאיש צוות ביקש בהודעה, וממתינות ל"כן" שלו =====
CREATE TABLE bot_actions (
  id          bigserial PRIMARY KEY,
  phone       text NOT NULL,
  user_id     text NOT NULL,
  action      jsonb NOT NULL,                     -- { type: approval|attendance|note, ... } אחרי בדיקה
  summary     text NOT NULL,                      -- מה נשלח לאיש הצוות לאישור
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled','failed','expired')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  result      text
);
CREATE INDEX bot_actions_phone_idx ON bot_actions (phone, created_at DESC);
