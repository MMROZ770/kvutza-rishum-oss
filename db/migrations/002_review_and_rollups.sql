SET search_path TO rishum;

-- החלטות מנהל על רישומים שסומנו לבדיקה (מחוץ לחלון, שעון חשוד וכו')
CREATE TABLE review_decisions (
  event_id    uuid PRIMARY KEY REFERENCES attendance_events(id),
  decision    text NOT NULL CHECK (decision IN ('applied','dismissed')),
  decided_by  text NOT NULL,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  note        text
);

-- שנת לימודים / תחילת תקופת הדיווח (לחישובי "מתחילת השנה")
INSERT INTO settings (key, value) VALUES ('report_start', '"2026-10-12"') ON CONFLICT (key) DO NOTHING;
