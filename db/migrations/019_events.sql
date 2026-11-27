-- סבב 9: אסיפות ומבחנים, על מודל כללי של "אירועים".
-- אירוע = אסיפה (meeting) או מבחן (exam). 'summons' שמור לעתיד: קריאה אישית למשגיח תוכל להפוך לאירוע עם מוזמן אחד.
-- נשמרים גם הסינון שלפיו נבחרו המוזמנים (audience) וגם הרשימה עצמה (event_invitees), כך שאפשר לרענן לפי הסינון
-- או לערוך את הרשימה ביד. הנוכחות באירוע נפרדת מהנוכחות בסדרים, ואינה משפיעה על האחוזים.
CREATE TABLE events (
  id           text PRIMARY KEY,
  kind         text NOT NULL DEFAULT 'meeting' CHECK (kind IN ('meeting', 'exam', 'summons')),
  title        text NOT NULL,
  on_date      date NOT NULL,                       -- התאריך (שעון ניו יורק); מוצג בתאריך עברי
  at_time      text CHECK (at_time ~ '^[0-2][0-9]:[0-5][0-9]$'),     -- שעת ההתחלה HH:MM, אם נקבעה
  end_time     text CHECK (end_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  place        text,
  notes        text,                                -- הערות לפני האירוע (מה להביא, מי מדבר)
  summary      text,                                -- הערה כללית אחרי האירוע (למשל סיכום המבחן)
  audience     jsonb,                               -- { mode: all|groups|yeshivot|attendance|filter|manual, filter } כפי שנבחר ביצירה
  max_grade    numeric(6,2),                        -- במבחן: הציון המרבי (ברירת מחדל 100)
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text,
  updated_at   timestamptz,
  cancelled_at timestamptz,                         -- בוטל: נשאר ברשימה עם סימון, בלי רישום נוכחות
  deleted_at   timestamptz                          -- נמחק: מוסתר מכל המסכים (נשאר ביומן)
);
CREATE INDEX events_date_idx ON events (on_date) WHERE deleted_at IS NULL;

CREATE TABLE event_invitees (
  event_id     text NOT NULL REFERENCES events(id),
  student_id   text NOT NULL REFERENCES students(id),
  source       text NOT NULL DEFAULT 'filter' CHECK (source IN ('filter', 'manual')),   -- מהסינון, או נוסף ביד
  added_by     text,
  added_at     timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,                         -- הוסר מהרשימה (הנתונים שנרשמו לו נשמרים)
  removed_by   text,
  attendance   text CHECK (attendance IN ('present', 'late', 'absent')),
  late_minutes integer CHECK (late_minutes BETWEEN 0 AND 600),
  marked_by    text,
  marked_at    timestamptz,
  grade        numeric(6,2),
  grade_note   text,
  graded_by    text,
  graded_at    timestamptz,
  document_id  text,                                -- המבחן הסרוק, בתיק האישי (documents), גלוי באזור האישי
  PRIMARY KEY (event_id, student_id)
);
CREATE INDEX event_invitees_student_idx ON event_invitees (student_id);
