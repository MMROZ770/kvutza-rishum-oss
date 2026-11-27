-- סבב 12: האזור האישי להורים (kvutza-parents-portal) קורא וכותב רק דרך מערכת הרישום, והאדמין שולט בו מכאן.
-- ההגדרות עצמן (פתוח / פיילוט / סגור, מה מוצג, מה מותר לערוך, בקשות, התראות, אנשי קשר) נשמרות בטבלת settings במפתח portal.
-- בכל הטבלאות: viewer = מי שמחובר לאזור האישי. מייל באותיות קטנות, או הטלפון של התלמיד בספרות בלבד (כניסה בקוד בסמס).

-- יומן הפעילות של האזור האישי: כניסות, פתיחת תיק, מסמכים, עריכות, בקשות, ומה שנדחה. מוצג לאדמין במסך "האזור האישי".
CREATE TABLE portal_activity (
  id           bigserial PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  viewer       text NOT NULL,
  viewer_kind  text NOT NULL CHECK (viewer_kind IN ('email', 'phone')),
  role         text NOT NULL,                          -- parent / student / staff / unknown
  student_id   text,
  action       text NOT NULL,                          -- login / card / document / photo / report / edit / request / subscription / message / denied
  detail       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX portal_activity_at_idx ON portal_activity (at DESC);
CREATE INDEX portal_activity_student_idx ON portal_activity (student_id, at DESC);
CREATE INDEX portal_activity_viewer_idx ON portal_activity (viewer, at DESC);

-- חסימות: כניסה, עריכת פרטים או בקשת אישורים. לתיק שלם (viewer ריק) או לחשבון אחד בתיק.
CREATE TABLE portal_blocks (
  id           bigserial PRIMARY KEY,
  student_id   text NOT NULL,
  viewer       text NOT NULL DEFAULT '',
  mode         text NOT NULL CHECK (mode IN ('access', 'edit', 'request')),
  note         text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, viewer, mode)
);

-- עריכות פרטים מהאזור האישי. כל עריכה נשמרת עם הערך הקודם, כך שאפשר לשחזר.
-- applied = הוחלה מיד · pending = ממתינה לאישור של הצוות (חשד להשחתה) · rejected = נדחתה · reverted = הוחלה ושוחזרה
CREATE TABLE portal_edits (
  id              bigserial PRIMARY KEY,
  student_id      text NOT NULL,
  family_id       text,
  viewer          text NOT NULL,
  viewer_kind     text NOT NULL,
  relation        text NOT NULL,                       -- parent / student / staff
  changes         jsonb NOT NULL DEFAULT '{}',         -- { שדה: { from, to } }
  status          text NOT NULL CHECK (status IN ('applied', 'pending', 'rejected', 'reverted')),
  flags           text[] NOT NULL DEFAULT '{}',        -- למה העריכה ממתינה לאישור
  photo_mime      text,                                -- תמונה חדשה (ממתינה או שהוחלה)
  photo           bytea,
  prev_photo_mime text,                                -- התמונה שהוחלפה, לשחזור
  prev_photo      bytea,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text
);
CREATE INDEX portal_edits_status_idx ON portal_edits (status, created_at DESC);
CREATE INDEX portal_edits_student_idx ON portal_edits (student_id, created_at DESC);

-- בקשות לאישור מהאזור האישי. הבקשה עצמה עוברת למשגיחים במסלול של הבוט (bot_requests: קוד של שלוש ספרות, הראשון שעונה קובע).
CREATE TABLE portal_requests (
  id              bigserial PRIMARY KEY,
  bot_request_id  bigint,
  student_id      text NOT NULL,
  viewer          text NOT NULL,
  viewer_kind     text NOT NULL,
  relation        text NOT NULL,
  action          jsonb NOT NULL,
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz,
  notified_at     timestamptz                          -- מתי המבקש קיבל הודעה על ההחלטה
);
CREATE INDEX portal_requests_student_idx ON portal_requests (student_id, created_at DESC);
CREATE INDEX portal_requests_bot_idx ON portal_requests (bot_request_id);

-- הודעות מהצוות להורים ולתלמידים באזור האישי.
-- audience: { kind: all | students | filter | view, studentIds, filter (עץ הסינון המתקדם), viewId (תצוגה שמורה) }
-- frequency: first_login = פעם אחת, בכניסה הראשונה של כל כתובת · until_dismissed = עד שלוחצים "הבנתי" · every_login = בכל כניסה · pinned = קבועה כל עוד בתוקף
CREATE TABLE portal_messages (
  id           bigserial PRIMARY KEY,
  title        text NOT NULL,
  body         text NOT NULL,
  tone         text NOT NULL DEFAULT 'info' CHECK (tone IN ('info', 'praise', 'warn')),
  audience     jsonb NOT NULL,
  who          text[] NOT NULL DEFAULT '{parent,student}',
  frequency    text NOT NULL CHECK (frequency IN ('first_login', 'until_dismissed', 'every_login', 'pinned')),
  starts_at    timestamptz NOT NULL DEFAULT now(),
  ends_at      timestamptz,
  active       boolean NOT NULL DEFAULT true,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
-- מי ראה כל הודעה, מתי, וכמה פעמים (אישור קריאה). session = מזהה אטום של החיבור באזור האישי.
CREATE TABLE portal_message_seen (
  message_id        bigint NOT NULL REFERENCES portal_messages(id),
  viewer            text NOT NULL,
  student_id        text NOT NULL,
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  first_session     text,
  views             int NOT NULL DEFAULT 1,
  dismissed_at      timestamptz,
  dismissed_session text,
  PRIMARY KEY (message_id, viewer, student_id)
);

-- התראות להורים: סיכום נוכחות יומי, שבועי או חודשי, בשעה ובאזור הזמן שההורה בחר, במייל ובוואטסאפ.
CREATE TABLE portal_subscriptions (
  id              bigserial PRIMARY KEY,
  student_id      text NOT NULL,
  viewer          text NOT NULL,
  viewer_kind     text NOT NULL,
  frequency       text NOT NULL CHECK (frequency IN ('off', 'daily', 'weekly', 'monthly')),
  send_time       text NOT NULL DEFAULT '20:00',       -- HH:MM באזור הזמן שלמטה
  weekday         smallint NOT NULL DEFAULT 0,         -- לסיכום שבועי: 0 = יום ראשון
  timezone        text NOT NULL DEFAULT 'America/New_York',
  channels        text[] NOT NULL DEFAULT '{email}',   -- email / whatsapp
  whatsapp_phone  text,
  paper           text NOT NULL DEFAULT 'a4',          -- a4 / letter
  source          text NOT NULL DEFAULT 'viewer',      -- viewer = ההורה בחר · default = ברירת המחדל של האדמין · admin = האדמין קבע
  next_at         timestamptz,
  last_sent_at    timestamptz,
  last_period     text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, viewer)
);
CREATE INDEX portal_subscriptions_due_idx ON portal_subscriptions (next_at) WHERE frequency <> 'off';
-- מה נשלח, למי, באיזה ערוץ ומה קרה (יומן השליחות, לאדמין)
CREATE TABLE portal_deliveries (
  id              bigserial PRIMARY KEY,
  subscription_id bigint,
  student_id      text NOT NULL,
  viewer          text NOT NULL,
  channel         text NOT NULL,                       -- email / whatsapp
  kind            text NOT NULL,                       -- daily / weekly / monthly / test / manual
  period_from     date,
  period_to       date,
  status          text NOT NULL,                       -- sent / failed / skipped
  detail          text,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_deliveries_at_idx ON portal_deliveries (at DESC);
CREATE INDEX portal_deliveries_student_idx ON portal_deliveries (student_id, at DESC);

-- "תצוגה כהורה": איש צוות לוחץ בכרטיס התלמיד, ונכנס לאזור האישי בלי קוד. קוד חד פעמי לדקה אחת; במסד נשמר רק הגיבוב שלו.
CREATE TABLE portal_preview_tokens (
  token_hash   text PRIMARY KEY,
  user_id      text NOT NULL,
  student_id   text,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

-- ===== Round 12, fixes after the team review (3 parts) =====

-- --- requests and edits ---
-- בקשות לאישור: ניסיונות שליחה והודעה, כדי ששום בקשה לא תיתקע ושום הודעה לא תאבד (B18).
ALTER TABLE portal_requests ADD COLUMN IF NOT EXISTS send_tries   smallint NOT NULL DEFAULT 0;   -- כמה פעמים ניסינו לשלוח למשגיחים בקשה שחיכתה לצאת השבת
ALTER TABLE portal_requests ADD COLUMN IF NOT EXISTS notify_tries smallint NOT NULL DEFAULT 0;   -- כמה פעמים ניסינו להודיע למבקש על ההחלטה
ALTER TABLE portal_requests ADD COLUMN IF NOT EXISTS last_try_at  timestamptz;                   -- הניסיון האחרון (שתי דקות בין ניסיון לניסיון)
ALTER TABLE portal_requests ADD COLUMN IF NOT EXISTS failed_at    timestamptz;                   -- הבקשה לא נשלחה למשגיחים אחרי חמישה ניסיונות ("לא נשלחה")

-- עריכות פרטים: מתי הצוות קיבל מייל על עריכה שממתינה (B19), ותמונה קטנה לרשימות לצד התמונה (B61).
ALTER TABLE portal_edits ADD COLUMN IF NOT EXISTS announced_at     timestamptz;
ALTER TABLE portal_edits ADD COLUMN IF NOT EXISTS photo_thumb      bytea;
ALTER TABLE portal_edits ADD COLUMN IF NOT EXISTS prev_photo_thumb bytea;

-- --- attendance summaries ---
-- היום האחרון שכבר נכלל בסיכום יומי של המנוי. הסיכום הבא מתחיל ביום שאחריו, כך שאף יום לא נשמט ואף יום לא נשלח פעמיים.
-- נכתב רק אחרי שליחה שהצליחה (או אחרי תקופה שלא נרשם בה דבר).
ALTER TABLE portal_subscriptions ADD COLUMN IF NOT EXISTS covered_to date;

-- שליחה נרשמת מראש ביומן השליחות כ"ממתינה" (status = pending), ורק אז נשלחת.
-- tries: כמה ניסיונות כבר היו. retry_at: מתי הניסיון הבא (בזמן שליחה: עד מתי השורה תפוסה אצל התהליך ששולח אותה).
ALTER TABLE portal_deliveries ADD COLUMN IF NOT EXISTS tries int NOT NULL DEFAULT 0;
ALTER TABLE portal_deliveries ADD COLUMN IF NOT EXISTS retry_at timestamptz;

-- שורה אחת לכל מנוי, תקופה וערוץ בין הממתינות והנשלחות: גם שני תהליכים לא ישלחו את אותו סיכום פעמיים
CREATE UNIQUE INDEX IF NOT EXISTS portal_deliveries_once_idx ON portal_deliveries (subscription_id, kind, period_from, period_to, channel)
  WHERE subscription_id IS NOT NULL AND status IN ('pending', 'sent') AND kind IN ('daily', 'weekly', 'monthly');
CREATE INDEX IF NOT EXISTS portal_deliveries_pending_idx ON portal_deliveries (retry_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS portal_deliveries_subscription_idx ON portal_deliveries (subscription_id, id DESC);

-- --- messages and admin ---
-- הודעות להורים: כל טעינה של כרטיס שואלת "מה המחובר הזה כבר ראה", לפי הכתובת שלו (B93 e).
CREATE INDEX IF NOT EXISTS portal_message_seen_viewer_idx ON portal_message_seen (viewer, student_id);

-- מתי הכותרת או התוכן של הודעה שונו לאחרונה, כדי ש"מי ראה" יאמר מי ראה את הנוסח הקודם (B84). השהיה והפעלה לא נחשבות שינוי.
ALTER TABLE portal_messages ADD COLUMN IF NOT EXISTS content_changed_at timestamptz;
