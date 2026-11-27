-- סבב 11: הבוט בשני ערוצים (צוות ותלמידים), גישה לתלמידים, יומן הבוט, תור שליחה והודעות אוטומטיות.
-- ההגדרות עצמן (מה מותר לענות, הנחיות, שעות שקט, מודל, מספרי בדיקה, עלייה לאוויר) נשמרות בטבלת settings במפתח bot2.

-- מי מהתלמידים רשאי לפנות לבוט. בשיטת "רשימה": רק מי שפתוח כאן. בשיטת "סינון" או "כולם": כל מי שמתאים, חוץ ממי שחסום כאן.
CREATE TABLE bot_access (
  student_id  text PRIMARY KEY,
  state       text NOT NULL CHECK (state IN ('open', 'blocked')),
  source      text NOT NULL DEFAULT 'manual',          -- manual / filter / import / evant
  note        text,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- יומן הגישה: כל פתיחה, חסימה, הסרה, ייבוא ושינוי שיטה, ומי עשה אותם
CREATE TABLE bot_access_log (
  id          bigserial PRIMARY KEY,
  student_id  text,                                    -- ריק בשינוי כללי (שיטה, ייבוא)
  action      text NOT NULL,                           -- open / block / remove / mode / import
  source      text,
  detail      jsonb NOT NULL DEFAULT '{}',
  user_id     text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_access_log_at_idx ON bot_access_log (at DESC);
CREATE INDEX bot_access_log_student_idx ON bot_access_log (student_id, at DESC);

-- יומן הבוט: כל הודעה נכנסת ומה נעשה בה (נענתה, טיוטה, התעלמות, מחוץ לגישה, מגבלה, תקלה...). הטקסטים מוצפנים.
-- משמש גם כזיכרון השיחה (ההודעות האחרונות מאותו מספר באותו ערוץ) וגם לספירת המגבלות.
CREATE TABLE bot_log (
  id          bigserial PRIMARY KEY,
  channel     text NOT NULL,                           -- students / staff / none
  via         text NOT NULL,                           -- sms / whatsapp / sim
  phone       text,
  who         text,                                    -- student / father / mother / parents / staff / unknown
  student_id  text,
  user_id     text,
  in_enc      text,
  out_enc     text,
  outcome     text NOT NULL,
  reason      text,
  model       text,
  cost        numeric,
  ms          integer,
  sms_id      bigint,                                  -- השורה ב־sms_incoming, כשההודעה הגיעה בסמס
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bot_log_phone_idx ON bot_log (phone, at DESC);
CREATE INDEX bot_log_at_idx ON bot_log (at DESC);

-- תור השליחה: תשובה שמחכה לסוף שעות השקט או לצאת השבת, והודעות אוטומטיות. כל שורה נתפסת לפני השליחה ונשלחת פעם אחת.
CREATE TABLE bot_outbox (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,                          -- reply / schedule
  channel      text NOT NULL,
  via          text NOT NULL DEFAULT 'sms',
  phone        text NOT NULL,
  student_id   text,
  user_id      text,
  text_enc     text NOT NULL,
  send_after   timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'failed', 'cancelled', 'test')),
  schedule_id  bigint,
  run_id       bigint,
  log_id       bigint,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz
);
CREATE INDEX bot_outbox_due_idx ON bot_outbox (status, send_after);
CREATE INDEX bot_outbox_schedule_idx ON bot_outbox (schedule_id, created_at DESC);

-- הודעות אוטומטיות: לפי שעה וימים בשבוע (או פעם אחת), לקהל מהסינון המתקדם, מתוך מי שיש לו גישה לבוט או לאנשי צוות
CREATE TABLE bot_schedules (
  id          bigserial PRIMARY KEY,
  channel     text NOT NULL DEFAULT 'students' CHECK (channel IN ('students', 'staff')),
  title       text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  schedule    jsonb NOT NULL,                          -- { every: daily|weekly|once, days, times, date }
  audience    jsonb NOT NULL DEFAULT '{}',             -- { kind: access|filter|staff, filter, userIds }
  body        text NOT NULL,
  next_run    timestamptz,
  last_run    timestamptz,
  created_by  text,
  updated_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX bot_schedules_due_idx ON bot_schedules (next_run) WHERE deleted_at IS NULL AND enabled;

-- כל ריצה של הודעה אוטומטית: כמה התאימו, כמה נשלחו, ומי (בבדיקה: רק מספרי הבדיקה קיבלו בפועל)
CREATE TABLE bot_schedule_runs (
  id           bigserial PRIMARY KEY,
  schedule_id  bigint NOT NULL,
  ran_at       timestamptz NOT NULL DEFAULT now(),
  manual       boolean NOT NULL DEFAULT false,
  live         boolean NOT NULL DEFAULT false,
  matched      integer NOT NULL DEFAULT 0,
  queued       integer NOT NULL DEFAULT 0,
  skipped      jsonb NOT NULL DEFAULT '{}',            -- { noPhone, blocked, ... }
  ran_by       text
);
CREATE INDEX bot_schedule_runs_idx ON bot_schedule_runs (schedule_id, ran_at DESC);
