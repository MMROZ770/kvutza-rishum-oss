-- סבב 10, תוספות: תבניות אישור. קיצור בחלונית האישור שממלא אותה בלחיצה אחת: סיבה, סדרים, משך רגיל והערה.
-- owner_id: של מי התבנית. NULL = משותפת לכל הצוות (רק מי שמורשה לקבוע ברירות מחדל לכולם יוצר ומשנה כזו).
-- days: כמה ימים האישור נמשך בדרך כלל (1 = אותו יום). start_offset: בכמה ימים אחרי התאריך שנבחר הוא מתחיל (0 = באותו יום).
-- start_seder / end_seder: NULL = הסדר הראשון / האחרון של היום. uses: כמה פעמים נבחרה, כדי שהנפוצות יופיעו ראשונות.
CREATE TABLE approval_templates (
  id           bigserial PRIMARY KEY,
  owner_id     text REFERENCES users(id),
  name         text NOT NULL,
  reasons      text[] NOT NULL DEFAULT '{}',
  start_seder  text,
  end_seder    text,
  days         integer NOT NULL DEFAULT 1 CHECK (days BETWEEN 1 AND 60),
  start_offset integer NOT NULL DEFAULT 0 CHECK (start_offset BETWEEN 0 AND 30),
  note         text,
  uses         integer NOT NULL DEFAULT 0,
  created_by   text NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX approval_templates_owner ON approval_templates (owner_id) WHERE deleted_at IS NULL;
