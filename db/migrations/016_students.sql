-- סבב 9: תלמיד חדש, ייבוא, סל המחזור ומספר מזהה לכל תלמיד.
SET search_path TO rishum;

-- ===== מספר מזהה: שתי אותיות באנגלית לפי הישיבה, ומספר רץ (למשל OY0123) =====
-- הקידומת לכל ישיבה נקבעת בהגדרות. בלי קידומת שנקבעה: ברירת מחדל לפי תעתיק של שם הישיבה.
-- המספר עצמו רץ על פני כל התלמידים (רצף אחד), ולכן אינו מתנגש גם כשמשנים קידומת או כששתי ישיבות חולקות אותה.
-- המספר ניתן פעם אחת ונשאר קבוע, גם אם התלמיד עובר ישיבה.
ALTER TABLE yeshivot ADD COLUMN id_prefix text CHECK (id_prefix ~ '^[A-Z]{2}$');
ALTER TABLE students ADD COLUMN student_no text;
CREATE UNIQUE INDEX students_student_no_idx ON students (upper(student_no));
CREATE SEQUENCE student_no_seq START 1;

-- ===== מי יצר את התלמיד ומאיפה, ומחיקה רכה (סל המחזור) =====
ALTER TABLE students ADD COLUMN source text;                 -- daata / manual / import / ai / mcp (NULL = מלפני הסבב, כלומר מדעתא או מההדגמה)
ALTER TABLE students ADD COLUMN created_by text;
ALTER TABLE students ADD COLUMN deleted_at timestamptz;      -- בסל המחזור: מוסתר מכל המסכים, מהרישום, מהדוחות, מהייצוא ומהעוזר
ALTER TABLE students ADD COLUMN deleted_by text;
ALTER TABLE students ADD COLUMN purged_at timestamptz;       -- נמחק לצמיתות על ידי אדמין: הפרטים האישיים נמחקו, נשארה שורה ריקה בשביל היומנים
CREATE INDEX students_deleted_idx ON students (deleted_at) WHERE deleted_at IS NOT NULL;

/** קידומת ברירת מחדל: ראשי התיבות של שתי המילים הראשונות בשם (בלי "ישיבת"), או שתי אותיות ממילה אחת. בתעתיק פשוט לאנגלית. */
CREATE FUNCTION student_prefix_default(name text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  words text[];
  w text;
  kept text[] := '{}';
  latin text;
  ch text;
  result text := '';
  i int;
BEGIN
  words := regexp_split_to_array(trim(regexp_replace(coalesce(name, ''), '["״׳''`.,()_/\\-]+', ' ', 'g')), '\s+');
  FOREACH w IN ARRAY words LOOP
    IF w <> '' AND lower(w) NOT IN ('ישיבת', 'ישיבה', 'ישיבות', 'מתיבתא', 'yeshiva', 'yeshivas', 'yeshivat', 'the') THEN
      kept := kept || upper(translate(w, 'אבגדהוזחטיכךלמםנןסעפףצץקרשת', 'ABGDHVZCTYKKLMMNNSAPFTTKRST'));
    END IF;
  END LOOP;
  IF coalesce(array_length(kept, 1), 0) >= 2 THEN
    result := left(regexp_replace(kept[1], '[^A-Z]', '', 'g'), 1) || left(regexp_replace(kept[2], '[^A-Z]', '', 'g'), 1);
  ELSIF coalesce(array_length(kept, 1), 0) = 1 THEN
    latin := regexp_replace(kept[1], '[^A-Z]', '', 'g');
    result := left(latin, 1);
    -- באות השנייה מדלגים על אותיות שבעברית משמשות כתנועה (א ה ו י ע), כדי שהקידומת תישמע כמו השם
    FOR i IN 2..length(latin) LOOP
      ch := substr(latin, i, 1);
      IF length(result) < 2 AND (ch NOT IN ('A', 'H', 'V', 'Y') OR i = length(latin)) THEN result := result || ch; END IF;
    END LOOP;
    IF length(result) < 2 THEN result := left(latin, 2); END IF;
  END IF;
  result := left(result || 'XX', 2);
  RETURN result;
END $$;

/** הקידומת שחלה על ישיבה (או על תלמיד בלי ישיבה: הגדרה student_no.fallback, ברירת מחדל KV) */
CREATE FUNCTION student_prefix(yeshiva text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT COALESCE(y.id_prefix, rishum.student_prefix_default(y.name)) FROM rishum.yeshivot y WHERE y.id = yeshiva),
    (SELECT CASE WHEN value->>'fallback' ~ '^[A-Z]{2}$' THEN value->>'fallback' END FROM rishum.settings WHERE key = 'student_no'),
    'KV')
$$;

/** כל תלמיד חדש (מכל מקור: טופס, ייבוא, דעתא, עוזר) מקבל מספר מיד כשהוא נוצר */
CREATE FUNCTION student_no_assign() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.student_no IS NULL OR NEW.student_no = '' THEN
    NEW.student_no := rishum.student_prefix(NEW.yeshiva_id) || lpad(nextval('rishum.student_no_seq')::text, 4, '0');
  ELSE
    NEW.student_no := upper(NEW.student_no);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER students_no BEFORE INSERT ON students FOR EACH ROW EXECUTE FUNCTION student_no_assign();

-- מספר לכל התלמידים הקיימים: לפי סדר הישיבות, ובתוך כל ישיבה לפי שם
WITH ordered AS (
  SELECT s.id, row_number() OVER (ORDER BY y.sort_order NULLS LAST, y.name NULLS LAST, s.last_name, s.first_name, s.id) AS n
  FROM students s LEFT JOIN yeshivot y ON y.id = s.yeshiva_id WHERE s.student_no IS NULL)
UPDATE students s SET student_no = student_prefix(s.yeshiva_id) || lpad(o.n::text, 4, '0') FROM ordered o WHERE o.id = s.id;
SELECT setval('student_no_seq', COALESCE((SELECT max(substring(student_no FROM 3)::int) FROM students WHERE student_no ~ '^[A-Z]{2}\d+$'), 0) + 1, false);

-- ===== סל המחזור =====
-- כל מה שנמחק מתיק של תלמיד מגיע לכאן: התלמיד עצמו, מסמך, הערה, שורה בהיסטוריית הסטטוס, תמונה.
-- רק אדמין רואה את הסל, משחזר ממנו או מוחק ממנו לצמיתות.
CREATE TABLE recycle_bin (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('student', 'document', 'note', 'status', 'photo')),
  ref_id      text NOT NULL,                     -- מזהה התלמיד / המסמך / ההערה / השורה
  student_id  text,
  label       text,                              -- מה נמחק, במילים (שם המסמך, נוסח מקוצר וכדומה)
  payload     jsonb,                             -- שורות שנמחקו מהמסד (היסטוריית סטטוס), לשחזור
  bytes       bytea,                             -- תמונה שהוסרה, לשחזור
  mime        text,
  deleted_at  timestamptz NOT NULL DEFAULT now(),
  deleted_by  text,
  restored_at timestamptz,
  restored_by text,
  purged_at   timestamptz,
  purged_by   text
);
CREATE INDEX recycle_bin_open_idx ON recycle_bin (deleted_at DESC) WHERE restored_at IS NULL AND purged_at IS NULL;

-- מסמכים והערות שכבר נמחקו (מחיקה רכה) מופיעים בסל
INSERT INTO recycle_bin (kind, ref_id, student_id, label, deleted_at)
  SELECT 'document', id, student_id, title, deleted_at FROM documents WHERE deleted_at IS NOT NULL;
INSERT INTO recycle_bin (kind, ref_id, student_id, label, deleted_at)
  SELECT 'note', id::text, student_id, CASE WHEN visibility = 'external' THEN left(body_plain, 80) ELSE 'הערה פנימית' END, deleted_at FROM student_notes WHERE deleted_at IS NOT NULL;

-- ===== ייבוא תלמידים מקובץ או מגיליון =====
-- כל ייבוא הוא עבודה ברקע. השורות נשמרות כאן, ולכל שורה התוצאה שלה: נוצר / עודכן / נכשל (עם קוד וסיבה) / ממתין.
CREATE TABLE student_imports (
  id          text PRIMARY KEY,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  source      jsonb NOT NULL,                    -- { kind: sheet|xlsx|csv, name, url }
  headers     jsonb NOT NULL,                    -- כותרות העמודות
  rows        jsonb NOT NULL,                    -- [[...]] הערכים כפי שנקראו
  mapping     jsonb,                             -- { עמודה: שדה }
  fixed       jsonb,                             -- { שדה: ערך קבוע לכל השורות }
  options     jsonb,                             -- { mode: create|upsert|update, dateOrder: dmy|mdy }
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'done', 'stopped')),
  results     jsonb NOT NULL DEFAULT '{}',       -- { אינדקס שורה: { status, id, studentNo, code, reason, photo } }
  started_at  timestamptz,
  finished_at timestamptz,
  heartbeat   timestamptz                        -- עדכון אחרון מהעבודה שרצה (עבודה שנעצרה באמצע מזוהה לפי זה)
);
CREATE INDEX student_imports_created_idx ON student_imports (created_at DESC);
