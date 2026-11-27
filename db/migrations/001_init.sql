-- מבנה בסיסי של מערכת הרישום.
-- כל הטבלאות בסכמה rishum, כדי להפריד אותן מטבלאות האזור האישי באותו מסד.

CREATE SCHEMA IF NOT EXISTS rishum;
SET search_path TO rishum;

-- ===== מבנה הישיבה =====
CREATE TABLE registration_groups (            -- קבוצות רישום: פרידמן / ארשינוב / בוגרי קבוצה
  id            text PRIMARY KEY,
  name          text NOT NULL,
  sort_order    int  NOT NULL DEFAULT 0,
  threshold_kind  text NOT NULL DEFAULT 'inherit' CHECK (threshold_kind IN ('inherit','count','percent')),
  threshold_value numeric,                       -- סף רישום לקבוצה (אם לא inherit)
  daata_id      text UNIQUE
);

CREATE TABLE yeshivot (                       -- ישיבות גדולות (ישיבת המוצא)
  id         text PRIMARY KEY,
  name       text NOT NULL,
  sort_order int  NOT NULL DEFAULT 0,
  daata_id   text UNIQUE
);

CREATE TABLE classes (                         -- כיתות
  id        text PRIMARY KEY,
  name      text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  daata_id  text UNIQUE
);

-- ===== תלמידים =====
CREATE TABLE students (
  id                 text PRIMARY KEY,
  last_name          text NOT NULL,
  first_name         text NOT NULL,
  nickname           text,                     -- כינוי מבדיל
  father_name        text,                     -- לצורך (ב"ר ...) בכפילויות
  first_name_en      text,
  last_name_en       text,
  birth_date         date,
  photo_url          text,
  yeshiva_id         text REFERENCES yeshivot(id),
  group_id           text REFERENCES registration_groups(id),
  kvutza_year        text,                     -- שנת הקבוצה, למשל תשפ"ז
  phone              text,
  phone_alt          text,
  email              text,
  enrolled_on        date,                     -- הצטרפות (כולל)
  exit_on            date,                     -- עזיבה (היום עצמו לא נספר)
  acceptance_terms   text CHECK (acceptance_terms IN ('none','required','signed')),
  dorm_unit          text,                     -- שיבוץ פנימייה (בניין / דירה / חדר)
  daata_id           text UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX students_group_idx ON students(group_id);

CREATE TABLE student_status_periods (          -- היסטוריית סטטוס: פעיל / מושהה / ניסיון / עזב
  id          bigserial PRIMARY KEY,
  student_id  text NOT NULL REFERENCES students(id),
  status      text NOT NULL CHECK (status IN ('active','suspended','trial','left')),
  starts_on   date NOT NULL,
  reason      text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX status_student_idx ON student_status_periods(student_id, starts_on);

CREATE TABLE class_members (
  class_id   text NOT NULL REFERENCES classes(id),
  student_id text NOT NULL REFERENCES students(id),
  PRIMARY KEY (class_id, student_id)
);

CREATE TABLE families (
  id                text PRIMARY KEY,
  father_name       text,
  mother_name       text,
  father_occupation text,
  mother_occupation text,
  father_phone      text,
  mother_phone      text,
  parents_phone_alt text,
  father_email      text,
  mother_email      text,
  address           text,
  city              text,
  country           text,
  postal_code       text
);
CREATE TABLE student_families (
  student_id text NOT NULL REFERENCES students(id),
  family_id  text NOT NULL REFERENCES families(id),
  PRIMARY KEY (student_id, family_id)
);

-- שדות מותאמים אישית והערות, עם סיווג פנימי / חיצוני.
CREATE TABLE custom_fields (
  id          text PRIMARY KEY,
  label       text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('text','number','hebrew_date','boolean','choice','link')),
  choices     jsonb,
  visibility  text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal','external')),
  sort_order  int NOT NULL DEFAULT 0
);
CREATE TABLE custom_field_values (
  field_id    text NOT NULL REFERENCES custom_fields(id),
  student_id  text NOT NULL REFERENCES students(id),
  value_plain text,        -- שדה חיצוני
  value_enc   text,        -- שדה פנימי: מוצפן במפתח של מערכת הרישום בלבד
  PRIMARY KEY (field_id, student_id)
);
CREATE TABLE student_notes (
  id          bigserial PRIMARY KEY,
  student_id  text NOT NULL REFERENCES students(id),
  visibility  text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal','external')),
  body_plain  text,        -- הערה חיצונית
  body_enc    text,        -- הערה פנימית: מוצפנת
  author_id   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

-- ===== סדרים =====
CREATE TABLE sedarim (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  sort_order    int  NOT NULL,
  summary_bucket text,                          -- סדר שאליו הוא נספר בסיכומים (נגלה מוצ"ש -> נגלה אחה"צ)
  is_one_time   boolean NOT NULL DEFAULT false,
  counts_in_overall boolean NOT NULL DEFAULT true,
  active_from   date,                           -- סדר עונתי: מתי פעיל
  active_until  date,
  is_active     boolean NOT NULL DEFAULT true,
  daata_id      text UNIQUE
);

CREATE TABLE seder_schedules (                  -- שעות לפי יום בשבוע (0=ראשון ... 6=שבת)
  seder_id   text NOT NULL REFERENCES sedarim(id),
  weekday    int  NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  starts_at  time NOT NULL,
  ends_at    time NOT NULL,
  PRIMARY KEY (seder_id, weekday)
);

CREATE TABLE seder_day_overrides (              -- שינוי או ביטול של סדר ביום מסוים
  seder_id   text NOT NULL REFERENCES sedarim(id),
  on_date    date NOT NULL,
  group_id   text REFERENCES registration_groups(id),   -- NULL = לכל הישיבה
  cancelled  boolean NOT NULL DEFAULT false,
  starts_at  time,
  ends_at    time,
  late_start_at timestamptz,                    -- "התחלתי מאוחר"
  created_by text,
  PRIMARY KEY (seder_id, on_date)
);

CREATE TABLE vacations (                        -- שבת חופשה / בין הזמנים
  id              bigserial PRIMARY KEY,
  name            text NOT NULL,
  starts_on       date NOT NULL,
  ends_on         date NOT NULL,
  leave_after_seder text REFERENCES sedarim(id),
  return_at_seder   text REFERENCES sedarim(id)
);

-- ===== נוכחות =====
-- יומן רישומים שאי אפשר למחוק ממנו: כל לחיצה, עם המכשיר והחתימה.
CREATE TABLE attendance_events (
  id            uuid PRIMARY KEY,
  student_id    text NOT NULL REFERENCES students(id),
  seder_id      text NOT NULL REFERENCES sedarim(id),
  on_date       date NOT NULL,
  status        text NOT NULL CHECK (status IN ('present','late','absent','clear')),
  marked_at     timestamptz NOT NULL,           -- שעת הלחיצה (מתוקנת לפי שעון השרת)
  device_time   timestamptz,                    -- השעה כפי שהמכשיר דיווח
  clock_offset_ms bigint,
  received_at   timestamptz NOT NULL DEFAULT now(),
  user_id       text NOT NULL,
  session_id    text,
  device_id     text,
  signature     text,
  outcome       text NOT NULL CHECK (outcome IN ('applied','flagged','rejected')),
  outcome_reason text
);
CREATE INDEX att_events_slot_idx ON attendance_events(on_date, seder_id);

-- המצב הנוכחי לכל תלמיד, סדר ותאריך.
CREATE TABLE attendance_marks (
  student_id  text NOT NULL REFERENCES students(id),
  seder_id    text NOT NULL REFERENCES sedarim(id),
  on_date     date NOT NULL,
  status      text NOT NULL CHECK (status IN ('present','late','absent','cleared')),  -- cleared = הסימון בוטל (נשמר כדי שרשומה ישנה לא תחזיר אותו)
  marked_at   timestamptz NOT NULL,
  event_id    uuid NOT NULL,
  PRIMARY KEY (student_id, seder_id, on_date)
);
CREATE INDEX att_marks_date_idx ON attendance_marks(on_date);

-- ===== אישורים =====
CREATE TABLE approvals (
  id              text PRIMARY KEY,
  reason          text NOT NULL CHECK (reason IN ('home','family_event','medical','shlichus','ohel','military','other')),
  starts_on       date NOT NULL,
  start_seder     text NOT NULL REFERENCES sedarim(id),
  ends_on         date NOT NULL,
  end_seder       text NOT NULL REFERENCES sedarim(id),
  recurrence_weekdays int[],                    -- אישור חוזר
  recurrence_until    date,
  note_internal_enc   text,                     -- הערה פנימית, מוצפנת
  note_parents        text,                     -- הערה להורים
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz,
  cancelled_by    text,
  daata_id        text UNIQUE
);
CREATE TABLE approval_students (
  approval_id text NOT NULL REFERENCES approvals(id),
  student_id  text NOT NULL REFERENCES students(id),
  PRIMARY KEY (approval_id, student_id)
);

-- ===== משתמשים, הרשאות ומכשירים =====
CREATE TABLE users (
  id            text PRIMARY KEY,
  display_name  text NOT NULL,
  email         text UNIQUE,
  phone         text UNIQUE,
  role          text NOT NULL CHECK (role IN ('admin','manager','mashgiach','rav_kita','registrar')),
  password_hash text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text
);
CREATE TABLE user_permission_overrides (        -- הרשאה שנוספה (true) או נשללה (false)
  user_id    text NOT NULL REFERENCES users(id),
  permission text NOT NULL,
  granted    boolean NOT NULL,
  PRIMARY KEY (user_id, permission)
);
CREATE TABLE user_scopes (                      -- קבוצות / כיתות שהמשתמש אחראי עליהן
  user_id    text NOT NULL REFERENCES users(id),
  scope_kind text NOT NULL CHECK (scope_kind IN ('group','class')),
  scope_id   text NOT NULL,
  PRIMARY KEY (user_id, scope_kind, scope_id)
);
CREATE TABLE user_student_overrides (           -- תלמיד שנחסם (false) או נפתח (true) למשתמש
  user_id    text NOT NULL REFERENCES users(id),
  student_id text NOT NULL REFERENCES students(id),
  allowed    boolean NOT NULL,
  PRIMARY KEY (user_id, student_id)
);

CREATE TABLE sessions (                         -- נשמרות גם אחרי יציאה, כדי לאמת רישומי אופליין
  id          text PRIMARY KEY,                 -- מזהה ציבורי (נשלח בתוך רישום חתום)
  key_hash    text NOT NULL UNIQUE,             -- sha256 של עוגיית הכניסה
  user_id     text NOT NULL REFERENCES users(id),
  device_id   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  ended_at    timestamptz
);

CREATE TABLE login_codes (
  id          bigserial PRIMARY KEY,
  user_id     text NOT NULL REFERENCES users(id),
  channel     text NOT NULL CHECK (channel IN ('email','sms')),
  purpose     text NOT NULL CHECK (purpose IN ('login','reset')),
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    int NOT NULL DEFAULT 0,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (                          -- טאבלטים מהימנים
  id           text PRIMARY KEY,
  label        text NOT NULL,
  public_key   jsonb NOT NULL,                  -- JWK של מפתח ECDSA P-256; המפתח הפרטי לא יוצא מהמכשיר
  enrolled_by  text NOT NULL,
  enrolled_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  last_seen_at timestamptz,
  last_sync_at timestamptz                      -- השליחה המוצלחת האחרונה (לזיהוי שעון שהוזז אחורה)
);

-- ===== הגדרות ויומן =====
CREATE TABLE settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE audit_log (                        -- יומן פעולות שאי אפשר למחוק ממנו
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    text,
  device_id  text,
  action     text NOT NULL,
  entity     text,
  entity_id  text,
  before     jsonb,
  after      jsonb
);

-- הגנה: אי אפשר למחוק או לשנות שורות ביומנים.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only table: %', TG_TABLE_NAME;
END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER attendance_events_append_only BEFORE UPDATE OR DELETE ON attendance_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
