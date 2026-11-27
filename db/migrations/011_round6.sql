-- סבב 6: מצב "נקרא" להודעות סמס, הודעות נכנסות מאיבנט (webhook), הצהרת רושם, תאריך סיום לסטטוס, תבניות וואטסאפ.

-- ===== סמס: מצב "נקרא" משלנו =====
-- איבנט לא מאפשרת לסמן שיחה כנקראה דרך החיבור, ולכן המערכת שומרת בעצמה מתי כל שיחה נקראה.
CREATE TABLE sms_threads (
  contact_key  text PRIMARY KEY,                 -- מזהה איש הקשר באיבנט
  read_at      timestamptz,
  force_unread boolean NOT NULL DEFAULT false,   -- "סמן כלא נקרא"
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- שיחות שהיו לפני ההתקנה נחשבות נקראות
INSERT INTO settings (key, value) VALUES ('sms_read_baseline', to_jsonb(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) ON CONFLICT (key) DO NOTHING;

-- ===== סמס נכנס מאיבנט (webhook) וטיוטת תשובה של הבוט =====
CREATE TABLE sms_incoming (
  id           bigserial PRIMARY KEY,
  inbox_id     bigint UNIQUE,                    -- מזהה ההודעה באיבנט; מונע קליטה כפולה
  evant_user   bigint,
  phone        text,
  name         text,
  body_enc     text NOT NULL,                    -- מוצפן במפתח הפנימי
  received_at  timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  student_id   text,
  who          text,                             -- student / father / mother / staff / unknown
  draft_enc    text,                             -- טיוטת תשובה שהבוט ניסח (פנימית, לא נשלחת לבד)
  draft_state  text NOT NULL DEFAULT 'none' CHECK (draft_state IN ('none','pending','ready','failed','sent','dismissed')),
  draft_meta   jsonb,
  draft_at     timestamptz
);
CREATE INDEX sms_incoming_at_idx ON sms_incoming (received_at DESC);
CREATE INDEX sms_incoming_user_idx ON sms_incoming (evant_user);

-- ===== הצהרת הרושם בסיום הרישום =====
CREATE TABLE seder_declarations (
  id           bigserial PRIMARY KEY,
  seder_id     text NOT NULL REFERENCES sedarim(id),
  on_date      date NOT NULL,
  registrar    text NOT NULL,                    -- שם הרושם כפי שנבחר או הוקלד (לא שם המשתמש)
  statement    text NOT NULL,                    -- נוסח ההצהרה כפי שהוצג בזמן החתימה
  signature    text NOT NULL,                    -- החתימה (תמונת PNG קטנה, data URL)
  signed_at    timestamptz NOT NULL DEFAULT now(),
  user_id      text,
  device_id    text,
  marks_count  integer NOT NULL DEFAULT 0,       -- כמה תלמידים הרושם רשם בסדר עד החתימה
  client_key   text UNIQUE
);
CREATE INDEX seder_declarations_slot_idx ON seder_declarations (on_date, seder_id);
-- חתימה חדשה משנה את חישוב הנוכחות של אותו יום (סדר בלי הצהרה לא נספר, כשההצהרה נדרשת)
CREATE TRIGGER declarations_log_ins AFTER INSERT ON seder_declarations REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_insert();

INSERT INTO settings (key, value) VALUES ('declaration', '{"mode":"required","from":null,"text":"אני מצהיר שסיימתי לעבור בכל רחבי 770, כולל בזאל למעלה ובעזרת נשים קינגסטון, ורשמתי את הנוכחות של כל התלמידים שראיתי, ולמיטב ידיעתי לא נשארו עוד תלמידים שראיתי בסדר ולא רשמתי.","names":["ישראל גד פלדיני","מ\"מ גרייזמאן","משה קסטל","לוי סלונים"]}')
  ON CONFLICT (key) DO NOTHING;

-- ===== סטטוס: תאריך סיום =====
-- תקופה מסתיימת כשמתחילה התקופה הבאה. ends_on מתעד שהמשתמש קבע סיום מראש (התקופה שאחריה נוצרה יחד איתה).
ALTER TABLE student_status_periods ADD COLUMN IF NOT EXISTS ends_on date;
ALTER TABLE student_status_periods ADD COLUMN IF NOT EXISTS pair_id text;

-- ===== וואטסאפ: תבניות שהוגשו לאישור מתוך המערכת =====
CREATE TABLE wa_templates (
  id           bigserial PRIMARY KEY,
  name         text NOT NULL,
  language     text NOT NULL DEFAULT 'he',
  category     text NOT NULL DEFAULT 'UTILITY',
  body         text NOT NULL,
  examples     jsonb NOT NULL DEFAULT '[]',
  meta_id      text,
  status       text NOT NULL DEFAULT 'draft',    -- draft / PENDING / APPROVED / REJECTED / PAUSED / DISABLED
  reason       text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, language)
);

-- ===== הגדרות חיבור שנשמרות מוצפנות במסד (במקום משתני סביבה), כדי שאדמין יוכל לחבר שירות מתוך המערכת =====
CREATE TABLE secrets (
  key        text PRIMARY KEY,
  value_enc  text NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
