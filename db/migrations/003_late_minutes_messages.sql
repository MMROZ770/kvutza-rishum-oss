SET search_path TO rishum;

-- ראשי תיבות לסדר (ח״ב, נ״ב...) וזמן איחור אוטומטי לכל סדר (דקות מתחילת הסדר; NULL = ברירת המחדל הכללית)
ALTER TABLE sedarim ADD COLUMN short_name text;
ALTER TABLE sedarim ADD COLUMN late_after_minutes int CHECK (late_after_minutes BETWEEN 0 AND 600);
UPDATE sedarim SET short_name = CASE
  WHEN name LIKE '%חסידות%בוקר%' THEN 'ח״ב'
  WHEN name LIKE '%נגלה%בוקר%' THEN 'נ״ב'
  WHEN name LIKE '%נגלה%מוצ%' THEN 'נ״מ'
  WHEN name LIKE '%נגלה%אח%' OR name LIKE '%נגלה%צהר%' THEN 'נ״א'
  WHEN name LIKE '%חסידות%ערב%' THEN 'ח״ע'
  ELSE left(name, 3) END WHERE short_name IS NULL;
INSERT INTO settings (key, value) VALUES ('late_after_minutes', '15') ON CONFLICT (key) DO NOTHING;

-- דקות איחור (רק כשהמצב "איחור")
ALTER TABLE attendance_events ADD COLUMN late_minutes int CHECK (late_minutes BETWEEN 0 AND 600);
ALTER TABLE attendance_marks ADD COLUMN late_minutes int CHECK (late_minutes BETWEEN 0 AND 600);

-- ===== הודעות =====
CREATE TABLE message_templates (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  body       text NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id           text PRIMARY KEY,
  body         text NOT NULL,
  subject      text,
  kind         text NOT NULL DEFAULT 'message' CHECK (kind IN ('message','summons')),
  filters      jsonb,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  scheduled_at timestamptz,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','done','cancelled')),
  idempotency_key text UNIQUE                -- מזהה פעולת השליחה מהדפדפן: ניסיון חוזר לא שולח שוב
);

CREATE TABLE message_recipients (
  id           bigserial PRIMARY KEY,
  message_id   text NOT NULL REFERENCES messages(id),
  student_id   text NOT NULL REFERENCES students(id),
  channel      text NOT NULL CHECK (channel IN ('sms','email')),
  audience     text NOT NULL CHECK (audience IN ('student','parents')),
  address      text NOT NULL,
  body         text NOT NULL,              -- הנוסח הסופי אחרי מילוי השדות האישיים
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','uncertain','skipped')),
  error        text,
  sent_at      timestamptz,
  UNIQUE (message_id, student_id, channel, audience, address)
);
CREATE INDEX message_recipients_student_idx ON message_recipients(student_id);

-- ===== קריאה למשגיח =====
CREATE TABLE summons (
  id          text PRIMARY KEY,
  message_id  text REFERENCES messages(id),
  title       text NOT NULL,
  columns     jsonb NOT NULL,               -- העמודות שנבחרו בבונה העמודות
  sheet_url   text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE summons_students (
  summons_id     text NOT NULL REFERENCES summons(id),
  student_id     text NOT NULL REFERENCES students(id),
  appeared       boolean,                   -- "ניגש?"
  recommendation text,                      -- "סיכום המלצת ראש הישיבה"
  updated_at     timestamptz,
  updated_by     text,
  PRIMARY KEY (summons_id, student_id)
);
