-- סבב 13: כתובות מייל לא אמינות. מייל שחזר כי תיבת הנמען מלאה מסמן את הכתובת, והמערכת לא שולחת אליה שוב עד ששוחררה במפורש.
-- לפי הכתובת עצמה: גם כשהיא נמחקת מכרטיס ומוזנת שוב, היא נשארת מסומנת.
CREATE TABLE mail_unreliable (
  address      text PRIMARY KEY,                 -- באותיות קטנות
  reason       text NOT NULL,                    -- mailbox_full | manual
  detail       text,                             -- הנוסח מהודעת ההחזרה
  source       text,                             -- account:messageId של הודעת ההחזרה
  first_at     timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now(),
  count        integer NOT NULL DEFAULT 1,
  released_at  timestamptz,                      -- שוחררה: מותר לשלוח שוב (עד ההחזרה הבאה)
  released_by  text
);
CREATE TABLE mail_bounce_seen (                  -- הודעות החזרה שכבר נבדקו
  message_id   text PRIMARY KEY,
  seen_at      timestamptz NOT NULL DEFAULT now()
);
