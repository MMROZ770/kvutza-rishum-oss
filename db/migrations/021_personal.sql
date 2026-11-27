-- סבב 9: אישי. תזכורות מכל מקום, משימות לצוות, התראות קבועות ודוח בוקר, ותצוגות שמורות.
-- (לוח הבקרה האישי נשמר בהעדפות המשתמש, user_prefs, ובברירות המחדל של האדמין, settings.ui_defaults.)

-- ===== תזכורות, משימות והודעות במערכת =====
-- kind: reminder = תזכורת אישית · task = משימה (user_id = מי שהיא מוטלת עליו) · notice = הודעה במערכת (דוח בוקר, התראה קבועה, משימה שהוטלה)
-- context: למה התזכורת קשורה. { type: free | student | mail | sms | wa | approval | link, ... } (המזהים של אותו דבר)
-- due_at: מתי להזכיר (בתזכורת חוזרת: המועד הבא) · fired_at: מתי הזכירה לאחרונה · seen_at: מתי המשתמש סימן שראה
CREATE TABLE reminders (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL DEFAULT 'reminder' CHECK (kind IN ('reminder', 'task', 'notice')),
  user_id     text NOT NULL REFERENCES users(id),
  created_by  text NOT NULL REFERENCES users(id),
  title       text NOT NULL,
  note        text,
  body        text,                                    -- תוכן מוכן (בהודעות: דוח הבוקר, תוצאות התראה קבועה)
  due_at      timestamptz,                             -- NULL = משימה בלי מועד
  all_day     boolean NOT NULL DEFAULT false,          -- משימה ליום מסוים, בלי שעה
  repeat      text CHECK (repeat IN ('daily', 'weekly', 'monthly')),
  channels    text[] NOT NULL DEFAULT '{}',            -- email / sms / whatsapp (במערכת: תמיד)
  targets     jsonb,                                   -- { email: [...], sms: [...], whatsapp: [...] }; ריק = הכתובות של המשתמש
  content     text NOT NULL DEFAULT 'full' CHECK (content IN ('full', 'brief')),
  ai_summary  boolean NOT NULL DEFAULT false,
  context     jsonb,
  student_id  text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'doing', 'done', 'cancelled')),
  rule_id     bigint,                                  -- ההתראה הקבועה שיצרה את ההודעה
  fired_at    timestamptz,
  seen_at     timestamptz,
  done_at     timestamptz,
  done_by     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminders_due ON reminders (due_at) WHERE status IN ('open', 'doing');
CREATE INDEX reminders_user ON reminders (user_id, status);
CREATE INDEX reminders_creator ON reminders (created_by) WHERE kind = 'task';
CREATE INDEX reminders_student ON reminders (student_id) WHERE student_id IS NOT NULL;

-- ===== התראות קבועות ודוח בוקר =====
-- kind: filter = "הודע לי על תלמידים ש..." לפי הסינון המתקדם · morning = דוח הבוקר האישי (אחד לכל משתמש)
-- schedule: { every: daily | weekly, time: 'HH:MM', days: [0..6] }. שבועי: הבדיקה רצה בשבת ב־02:00 (שעון ניו יורק), ונשלחת ביום ראשון בשעה שנבחרה.
CREATE TABLE reminder_rules (
  id          bigserial PRIMARY KEY,
  user_id     text NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('filter', 'morning')),
  title       text NOT NULL,
  filter      jsonb,
  options     jsonb NOT NULL DEFAULT '{}',
  schedule    jsonb NOT NULL,
  channels    text[] NOT NULL DEFAULT '{}',
  targets     jsonb,
  content     text NOT NULL DEFAULT 'full' CHECK (content IN ('full', 'brief')),
  ai_summary  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_ids    text[],
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminder_rules_next ON reminder_rules (next_run_at) WHERE active;
CREATE UNIQUE INDEX reminder_rules_one_morning ON reminder_rules (user_id) WHERE kind = 'morning';

-- ===== תצוגות שמורות: סינון ומיון של מסך, בשם =====
-- state: { search: '?…' (הכתובת של המסך), filter: הסינון המתקדם, extra: מה שהמסך שומר בעצמו }
-- shared: גלויה לכל המשתמשים (רק מי שמורשה לקבוע ברירות מחדל לכולם)
CREATE TABLE saved_views (
  id          bigserial PRIMARY KEY,
  user_id     text NOT NULL REFERENCES users(id),
  screen      text NOT NULL,
  name        text NOT NULL,
  state       jsonb NOT NULL,
  shared      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saved_views_screen ON saved_views (screen, user_id);
