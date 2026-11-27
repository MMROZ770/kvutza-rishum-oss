SET search_path TO rishum;

-- ===== פרטי תלמיד =====
ALTER TABLE students ADD COLUMN birth_hebrew text;          -- תאריך לידה עברי, נבחר בנפרד (לא מחושב מהלועזי): "יום|חודש|שנה"
ALTER TABLE students ADD COLUMN dorm_id text;               -- פנימייה מתוך הרשימה
ALTER TABLE students ADD COLUMN dorm_room text;             -- חדר / יחידה (טקסט חופשי קצר)

CREATE TABLE dorms (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  sort_order int  NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true
);

CREATE TABLE student_photos (
  student_id text PRIMARY KEY REFERENCES students(id),
  mime       text NOT NULL,
  bytes      bytea NOT NULL,
  thumb      bytea,                                        -- תמונה מוקטנת לרשימות
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

-- ===== העדפות תצוגה =====
CREATE TABLE user_prefs (
  user_id text NOT NULL REFERENCES users(id),
  key     text NOT NULL,
  value   jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ===== רשימת התקלות (במקום "רישומים לבדיקה": הכל מוכרע אוטומטית, והתקלה רק מתועדת) =====
CREATE TABLE faults (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  kind       text NOT NULL,                                -- attendance / sms / email / sync / ai / import / system
  severity   text NOT NULL DEFAULT 'warn' CHECK (severity IN ('info','warn','error')),
  summary    text NOT NULL,
  details    jsonb,
  user_id    text,
  device_id  text,
  student_id text
);
CREATE INDEX faults_at_idx ON faults(at DESC);

-- ===== מסמכים =====
CREATE TABLE documents (
  id          text PRIMARY KEY,
  student_id  text NOT NULL REFERENCES students(id),
  title       text NOT NULL,
  category    text,
  visibility  text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal','external')),
  mime        text NOT NULL,
  size_bytes  int  NOT NULL,
  bytes_plain bytea,                                       -- מסמך חיצוני
  bytes_enc   bytea,                                       -- מסמך פנימי: מוצפן במפתח של מערכת הרישום
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  daata_id    text UNIQUE
);
CREATE INDEX documents_student_idx ON documents(student_id);

-- ===== מעקב מכשירים חכמים =====
CREATE TABLE smart_devices (
  student_id       text PRIMARY KEY REFERENCES students(id),
  form_choice      text,                                   -- מה סומן בטופס ההיכרות
  form_note        text,
  questionnaire    text,                                   -- תשובת התלמיד בשאלון
  hanhala_note     text,                                   -- טופס ההמלצה של הנהלת הישיבה הקודמת
  has_smart        text NOT NULL DEFAULT 'unknown' CHECK (has_smart IN ('unknown','no','simple','smart')),
  parent_approval  text NOT NULL DEFAULT 'none' CHECK (parent_approval IN ('none','requested','received','refused')),
  parent_approval_on date,
  parent_approval_ref text,                                -- קישור להודעת המייל
  filter_installed boolean NOT NULL DEFAULT false,
  filter_kind      text,
  filter_on        date,
  company          text,
  model            text,
  imei             text,
  phone_il         text,
  phone_other      text,
  next_action      text,
  priority         int,
  assignee         text,
  follow_up_on     date,
  score_declared   int,
  score_technical  int,
  score_weighted   int,
  score_explain    text,
  notes_enc        text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text
);
CREATE TABLE smart_device_checks (
  id         bigserial PRIMARY KEY,
  student_id text NOT NULL REFERENCES students(id),
  phone      text,
  kind       text NOT NULL,                                -- imessage / rcs / whatsapp / other
  result     text NOT NULL CHECK (result IN ('positive','negative','unknown')),
  source     text,
  checked_on date,
  note       text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX smart_checks_student_idx ON smart_device_checks(student_id);

-- ===== בינה מלאכותית =====
CREATE TABLE ai_conversations (
  id         text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id),
  title      text,
  context    jsonb,                                        -- המסך שממנו נפתחה השיחה
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE TABLE ai_messages (
  id              bigserial PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES ai_conversations(id),
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content_enc     text NOT NULL,                           -- תוכן ההודעה (בלוקים), מוצפן
  usage           jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_conv_idx ON ai_messages(conversation_id, id);

-- ===== מיילים שנשלחו מהמערכת (מפתח חד־פעמי מונע שליחה כפולה) =====
CREATE TABLE mail_outbox (
  key        text PRIMARY KEY,
  account    text NOT NULL,
  to_addr    text NOT NULL,
  cc_addr    text,
  subject    text NOT NULL,
  student_id text,
  user_id    text NOT NULL,
  status     text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','failed','uncertain')),
  gmail_id   text,
  thread_id  text,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
  ('parent_sms_enabled', 'false'),
  ('ai', '{"enabled": true, "model": "claude-opus-5-5", "effort": "medium"}'),
  ('ui_defaults', '{}'),
  ('smart_lists', '{"filterKinds": ["MB סמארט (של הישיבה)", "ע\"י מענדי מרזל", "אחר"], "companies": ["Apple", "Samsung", "Xiaomi", "Google Pixel", "אחר"]}')
ON CONFLICT (key) DO NOTHING;
