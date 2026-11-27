SET search_path TO rishum;

-- ===== סנכרון חוזר מדעתא בלי לדרוס עריכות שנעשו כאן =====
-- כל עוד הרישום והעדכונים נעשים גם בדעתא, המערכת מושכת ממנה נתונים כל כמה דקות.
-- כדי שמשיכה חוזרת לא תדרוס עריכה שנעשתה במערכת הזו, נשמר לכל תלמיד "מה היה בדעתא במשיכה האחרונה":
--   שדה שהשתנה בדעתא מאז המשיכה האחרונה -> מתעדכן כאן.
--   שדה שלא השתנה בדעתא -> נשאר כמו שהוא כאן (גם אם נערך כאן בינתיים).
ALTER TABLE students  ADD COLUMN daata_snapshot jsonb;
ALTER TABLE approvals ADD COLUMN daata_hash text;

-- שורה אחת שמונעת שתי ריצות סנכרון במקביל (למשל בזמן הפעלה מחדש של השרת)
CREATE TABLE sync_lock (
  name       text PRIMARY KEY,
  holder     text,
  expires_at timestamptz NOT NULL DEFAULT 'epoch'
);
INSERT INTO sync_lock (name) VALUES ('daata');

-- הסנכרון האוטומטי מתחיל כבוי: מפעילים אותו בניהול ← חיבורים, אחרי ריצה ראשונה ידנית ("סנכרון עכשיו") ובדיקת התוצאה.
INSERT INTO settings (key, value) VALUES ('daata_sync', '{"enabled": false, "everyMinutes": 5, "fullEveryHours": 6}') ON CONFLICT (key) DO NOTHING;

-- ===== יומן השינויים: רק שינוי אמיתי נרשם =====
-- עד עכשיו כל פקודת כתיבה נרשמה ביומן, גם כזו שלא שינתה אף שורה. סנכרון שרץ כל כמה דקות היה ממלא את היומן
-- וגורם לשרת לטעון הכל מחדש בלי סיבה. מעכשיו נרשמת שורה רק כשנוספה, נמחקה או באמת השתנתה שורה.
DROP TRIGGER base_log ON students;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON students FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON students FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON families;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON families FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON families FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON student_families;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON student_families FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON student_families FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON student_status_periods;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON student_status_periods FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON student_status_periods FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON student_photos;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON student_photos FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON student_photos FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON class_members;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON class_members FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON class_members FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON classes;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON classes FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON classes FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON registration_groups;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON registration_groups FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON registration_groups FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON yeshivot;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON yeshivot FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON yeshivot FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON dorms;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON dorms FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON dorms FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON sedarim;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON sedarim FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON sedarim FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON seder_schedules;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON seder_schedules FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON seder_schedules FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON seder_day_overrides;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON seder_day_overrides FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON seder_day_overrides FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON vacations;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON vacations FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON vacations FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON approvals;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON approvals FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON approvals FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON approval_students;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON approval_students FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON approval_students FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
DROP TRIGGER base_log ON settings;
CREATE TRIGGER base_log_rows AFTER INSERT OR DELETE ON settings FOR EACH ROW EXECUTE FUNCTION log_base_change();
CREATE TRIGGER base_log_update AFTER UPDATE ON settings FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION log_base_change();
