-- סבב 5: שם מלא ושם לתצוגה, עריכת אישור, מייל (תזכורות), וואטסאפ, סיווג ושמות למסמכים.

-- שם פרטי מלא (למשל "מנחם מענדל"). first_name נשאר השם לתצוגה, כפי שהיה בדעתא (למשל מ"מ).
ALTER TABLE students ADD COLUMN first_name_full text;

-- בחלק מהשיבוצים נשמר לפני מספר החדר גם מספר הקומה ("4 · D-14"). הקומה מיותרת: נשאר רק החדר.
UPDATE students SET dorm_room = btrim(regexp_replace(dorm_room, '^.*·\s*', '')) WHERE dorm_room LIKE '%·%';

-- עריכת אישור קיים: מי ומתי
ALTER TABLE approvals ADD COLUMN updated_at timestamptz;
ALTER TABLE approvals ADD COLUMN updated_by text;

-- "הזכר לי בהמשך" על שרשור מייל. via: app = תזכורת במערכת · email / sms = גם הודעה למשתמש.
CREATE TABLE mail_reminders (
  id         bigserial PRIMARY KEY,
  account    text NOT NULL,
  thread_id  text NOT NULL,
  subject    text,
  user_id    text NOT NULL REFERENCES users(id),
  due_at     timestamptz NOT NULL,
  via        text NOT NULL DEFAULT 'app' CHECK (via IN ('app', 'email', 'sms')),
  note       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  fired_at   timestamptz,          -- מתי התזכורת הופעלה (ההודעה נשלחה והשרשור חזר ל"לא נקרא")
  done_at    timestamptz           -- המשתמש סימן שטיפל, או ביטל
);
CREATE INDEX mail_reminders_due ON mail_reminders (due_at) WHERE fired_at IS NULL AND done_at IS NULL;
CREATE INDEX mail_reminders_user ON mail_reminders (user_id) WHERE done_at IS NULL;

-- הודעות וואטסאפ (WhatsApp Cloud API). הודעות נכנסות מגיעות רק ב־webhook ואי אפשר לקרוא אותן שוב מהספק,
-- ולכן הן נשמרות כאן. התוכן מוצפן במפתח של מערכת הרישום.
CREATE TABLE wa_messages (
  id         bigserial PRIMARY KEY,
  wa_id      text UNIQUE,                                  -- המזהה של ההודעה אצל וואטסאפ
  direction  text NOT NULL CHECK (direction IN ('in', 'out')),
  phone      text NOT NULL,                                -- הצד השני, בפורמט בינלאומי (+1...)
  kind       text NOT NULL DEFAULT 'text',                 -- text / template / image / document / audio / other
  body_enc   text,
  template   text,
  status     text,                                         -- sent / delivered / read / failed (להודעות יוצאות)
  error      text,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    text,                                         -- מי שלח (להודעות יוצאות)
  read_at    timestamptz,                                  -- מתי נקראה במערכת (להודעות נכנסות)
  profile    text,                                         -- השם שהשולח קבע לעצמו בוואטסאפ
  client_key text UNIQUE                                   -- מפתח חד־פעמי של השליחה, נגד שליחה כפולה
);
CREATE INDEX wa_messages_phone ON wa_messages (phone, at DESC);
CREATE INDEX wa_messages_unread ON wa_messages (at DESC) WHERE direction = 'in' AND read_at IS NULL;

-- מסמכים שנקראים מהאזור האישי: מערכת הרישום קובעת להם שם, קטגוריה וסיווג.
-- visibility = 'internal' מסתיר את המסמך מההורים באזור האישי (האזור האישי קורא את הרשימה ממערכת הרישום).
CREATE TABLE document_overrides (
  doc_id     text PRIMARY KEY,                             -- 'portal:<מזהה>'
  title      text,
  category   text,
  visibility text CHECK (visibility IN ('internal', 'external')),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- קודי כניסה: הערוץ שבו נשלח הקוד (sms / email / whatsapp), לתיעוד
ALTER TABLE login_codes DROP CONSTRAINT IF EXISTS login_codes_channel_check;
ALTER TABLE login_codes ADD CONSTRAINT login_codes_channel_check CHECK (channel IN ('email', 'sms', 'whatsapp'));
