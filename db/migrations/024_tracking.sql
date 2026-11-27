-- סבב 10: רשימות מעקב. משגיח מסמן תלמידים "למעקב" ברשימות בשם (תלמיד יכול להיות בכמה רשימות).
-- לכל רשימה התראות משלה (מה, מתי, באיזה ערוץ ולמי) וגיליונות Google משלה (גיליון קבוע אחד, וכמה גיליונות דינמיים עם הגדרות).
-- מנהל ואדמין (הרשאת tracking.manage) רואים את כל הרשימות, ויוצרים ועורכים רשימות בשביל המשגיחים.
-- בלי רישום ב־change_log: שינוי ברשימות לא משנה את הנוכחות, ולא צריך לרענן בגללו את המטמון או את הגיליון החי.

-- ===== הרשימות =====
-- owner_id: של מי הרשימה (המשגיח). shares: [{ userId, edit }] = משתמשים נוספים שרואים את הרשימה (edit = גם עורכים אותה).
CREATE TABLE tracking_lists (
  id          bigserial PRIMARY KEY,
  owner_id    text NOT NULL REFERENCES users(id),
  title       text NOT NULL,
  note        text,
  color       text,
  shares      jsonb NOT NULL DEFAULT '[]',
  created_by  text NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tracking_lists_owner ON tracking_lists (owner_id);

-- ===== התלמידים שבכל רשימה =====
-- note: למה הוא במעקב (מופיע ברשימה ובגיליון)
CREATE TABLE tracking_members (
  list_id     bigint NOT NULL REFERENCES tracking_lists(id) ON DELETE CASCADE,
  student_id  text NOT NULL,
  note        text,
  added_by    text,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, student_id)
);
CREATE INDEX tracking_members_student ON tracking_members (student_id);

-- ===== התראות של רשימה =====
-- user_id: מי מקבל את ההתראה (וההרשאות וההיקף שלו קובעים אילו תלמידים נכללים).
-- kind: summary = סיכום הנוכחות של כולם · absent_day = רק אם מישהו לא נכח יום שלם בלי אישור
--       improved = רק אם מישהו נכח ביותר מ־X סדרים ביום · filter = כל כלל מהסינון המתקדם
-- options: { min, filter, span: day | yesterday | week, order: name | worst, onlyNew }
-- schedule: { every: daily | weekly, days: [0..6], times: ['HH:MM', ...] } (שעון ניו יורק). בשבת וביום טוב לא נשלח דבר: מה שהגיע זמנו נשלח במוצאי שבת / יום טוב.
CREATE TABLE tracking_alerts (
  id          bigserial PRIMARY KEY,
  list_id     bigint NOT NULL REFERENCES tracking_lists(id) ON DELETE CASCADE,
  user_id     text NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('summary', 'absent_day', 'improved', 'filter')),
  title       text,
  options     jsonb NOT NULL DEFAULT '{}',
  schedule    jsonb NOT NULL,
  channels    text[] NOT NULL DEFAULT '{}',
  targets     jsonb,
  active      boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_ids    text[],
  last_result text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tracking_alerts_next ON tracking_alerts (next_run_at) WHERE active;
CREATE INDEX tracking_alerts_list ON tracking_alerts (list_id);

-- ===== היסטוריה: כל הודעה שנוצרה מהתראה או מ"שלח עכשיו" =====
-- notice_id: ההודעה במערכת (טבלת reminders) שדרכה היא נשלחת · held: נדחתה בגלל שבת או יום טוב
CREATE TABLE tracking_sent (
  id          bigserial PRIMARY KEY,
  list_id     bigint NOT NULL REFERENCES tracking_lists(id) ON DELETE CASCADE,
  alert_id    bigint,
  user_id     text,
  kind        text NOT NULL,
  for_date    date,
  title       text NOT NULL,
  body        text NOT NULL,
  student_ids text[] NOT NULL DEFAULT '{}',
  channels    text[] NOT NULL DEFAULT '{}',
  notice_id   bigint,
  deliver_at  timestamptz NOT NULL,
  held        boolean NOT NULL DEFAULT false,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tracking_sent_list ON tracking_sent (list_id, created_at DESC);

-- ===== גיליונות Google של רשימה =====
-- kind: fixed = הגיליון הקבוע (אחד לרשימה, כל התלמידים) · dynamic = גיליון עם הגדרות משלו (חלק מהתלמידים, עמודות, ימים)
-- settings: { students: null | [ids], filter, columns: [...], days, sort } · state: { hash, lastSync, lastError, ... } (נכתב אחרי כל כתיבה לגיליון)
CREATE TABLE tracking_sheets (
  id          text PRIMARY KEY,
  list_id     bigint NOT NULL REFERENCES tracking_lists(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('fixed', 'dynamic')),
  title       text NOT NULL,
  url         text NOT NULL,
  settings    jsonb NOT NULL DEFAULT '{}',
  gids        jsonb,
  state       jsonb NOT NULL DEFAULT '{}',
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tracking_sheets_one_fixed ON tracking_sheets (list_id) WHERE kind = 'fixed';
CREATE INDEX tracking_sheets_list ON tracking_sheets (list_id);
