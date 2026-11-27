-- וואטסאפ: מספרים שביקשו להפסיק לקבל הודעות (שלחו "הסר" או STOP). שליחה אליהם נחסמת עד שהם כותבים "התחל" או START.
CREATE TABLE wa_optouts (
  phone      text PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  source     text NOT NULL DEFAULT 'message'      -- message = ביקש בהודעה · staff = סומן על ידי הצוות
);
