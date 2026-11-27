SET search_path TO rishum;

-- ===== יומן שינויים למטמון של השרת =====
-- השרת שומר בזיכרון את רשימת התלמידים ואת חישוב הנוכחות, כדי שכל מסך ייטען מיד.
-- כדי שהמטמון לעולם לא יציג נתון ישן, המסד עצמו רושם כאן כל שינוי, לא משנה מי כתב אותו
-- (המערכת, הייבוא מדעתא, או תיקון ידני). השרת קורא את השורות החדשות ומחשב מחדש רק את מה שהשתנה.
CREATE TABLE change_log (
  seq     bigserial PRIMARY KEY,
  topic   text NOT NULL,                 -- 'base' = תלמידים, סדרים, אישורים, הגדרות · 'marks' = רישומי נוכחות של תאריך · 'all' = הכל
  on_date date,
  at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX change_log_at_idx ON change_log (at);

CREATE FUNCTION log_base_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO rishum.change_log (topic) VALUES ('base');
  RETURN NULL;
END $$;

CREATE FUNCTION log_marks_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO rishum.change_log (topic, on_date) SELECT 'marks', d FROM (SELECT DISTINCT on_date AS d FROM new_rows) x;
  RETURN NULL;
END $$;
CREATE FUNCTION log_marks_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO rishum.change_log (topic, on_date) SELECT 'marks', d FROM (SELECT DISTINCT on_date AS d FROM old_rows) x;
  RETURN NULL;
END $$;

CREATE TRIGGER marks_log_ins AFTER INSERT ON attendance_marks REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_insert();
CREATE TRIGGER marks_log_upd AFTER UPDATE ON attendance_marks REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_insert();
CREATE TRIGGER marks_log_del AFTER DELETE ON attendance_marks REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION log_marks_delete();

CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON students               FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON families               FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON student_families       FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON student_status_periods FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON student_photos         FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON class_members          FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON classes                FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON registration_groups    FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON yeshivot               FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON dorms                  FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON sedarim                FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON seder_schedules        FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON seder_day_overrides    FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON vacations              FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON approvals              FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON approval_students      FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON settings               FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();

-- ===== סנכרון אוטומטי מדעתא =====
-- כל עוד הרישום עצמו נעשה בדעתא, המערכת מושכת ממנה את הנתונים כל כמה דקות. כאן נרשמת כל ריצה.
CREATE TABLE sync_runs (
  id          bigserial PRIMARY KEY,
  source      text NOT NULL,                       -- 'daata'
  mode        text NOT NULL,                       -- 'recent' = הימים האחרונים · 'full' = הכל
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  summary     jsonb,
  error       text
);
CREATE INDEX sync_runs_started_idx ON sync_runs (started_at DESC);

-- ===== מערכות שקוראות מהמערכת (האזור האישי, הגיליון, הבוט) =====
-- לכל מערכת מפתח גישה משלה, לקריאה בלבד. במסד נשמר רק גיבוב של המפתח.
CREATE TABLE api_clients (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  scopes       text[] NOT NULL DEFAULT '{}',        -- אילו נתונים מותר לקרוא
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

-- ===== משתמשים: טלפון בפורמט בינלאומי =====
-- עד עכשיו נשמרו רק 10 הספרות האחרונות. מעכשיו המספר נשמר במלואו (+1..., +972...), כמו אצל התלמידים.
UPDATE users SET phone = '+1' || phone WHERE phone ~ '^[2-9][0-9]{9}$';

-- ===== מכשירים חכמים: רשימת דגמים להשלמה אוטומטית =====
INSERT INTO settings (key, value) VALUES ('smart_models', '[]') ON CONFLICT (key) DO NOTHING;

-- ===== מכשירים חכמים: הסבר נפרד לכל אחד משלושת הדירוגים =====
-- עד עכשיו שלושת ההסברים נשמרו בשדה אחד (משוקלל, הצהרות, טכני - שורה לכל אחד), ולכן במסך נראה רק הסבר אחד.
ALTER TABLE smart_devices ADD COLUMN explain_declared text;
ALTER TABLE smart_devices ADD COLUMN explain_technical text;
ALTER TABLE smart_devices ADD COLUMN explain_weighted text;
UPDATE smart_devices SET
  explain_weighted  = NULLIF(split_part(score_explain, E'\n', 1), ''),
  explain_declared  = NULLIF(split_part(score_explain, E'\n', 2), ''),
  explain_technical = NULLIF(split_part(score_explain, E'\n', 3), '')
WHERE score_explain IS NOT NULL;

-- ===== עוזר ה־AI: תקציר שמור לכל מסמך =====
-- קריאה של PDF היא החלק היקר ביותר בשאלה לעוזר. לכן בפעם הראשונה שמסמך נקרא נשמר ממנו תקציר מלא (מוצפן),
-- ומאז העוזר קורא את התקציר. את המסמך המלא הוא פותח רק כשנדרש ציטוט מדויק.
CREATE TABLE document_digests (
  document_id text PRIMARY KEY REFERENCES documents(id),
  digest_enc  text NOT NULL,
  model       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
