-- סבב 11: חומר לימוד לכל סדר.
-- חומר הלימוד נשמר בנפרד מהחברותא, ויכול להיות מחובר לזוג או לעמוד בפני עצמו:
--   chavruta_id בלי student_id = חומר של הזוג: נרשם פעם אחת ומופיע אצל שני בני הזוג (כמו התווית).
--   student_id בלי chavruta_id = חומר אישי: לומד לבד, שיעור, או חלק אחר של הסדר.
--   שניהם                      = חומר אישי שלו עם החברותא הזו. אצלו הוא גובר על החומר של הזוג, והחברותא ממשיך לראות את החומר של הזוג.
-- לתלמיד יכולות להיות כמה רשומות באותו סדר (למשל חצי סדר עם חברותא, ואחר כך לבד).
-- material: שם אחיד וקצר, שלפיו ממיינים ומסננים (גמרא פסחים, המשך תרס״ו מסלול א). detail: פירוט רשות קצר (עם גפ״ת, חצי סדר).
-- source: מאיפה הגיעה הרשומה: staff (מסך), form (טופס שנקרא), connector (Claude / ChatGPT), assistant (העוזר הפנימי), portal (האזור האישי).
-- הסרה אינה מוחקת: ended_at, כדי שההיסטוריה תישאר.
CREATE TABLE study_items (
  id          bigserial PRIMARY KEY,
  seder_id    text NOT NULL REFERENCES sedarim(id),
  student_id  text REFERENCES students(id),
  chavruta_id bigint REFERENCES chavrutas(id),
  material    text NOT NULL,
  detail      text,
  sort        integer NOT NULL DEFAULT 0,
  source      text NOT NULL DEFAULT 'staff',
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  ended_by    text,
  CHECK (student_id IS NOT NULL OR chavruta_id IS NOT NULL)
);
CREATE INDEX study_items_student ON study_items (student_id) WHERE ended_at IS NULL;
CREATE INDEX study_items_chavruta ON study_items (chavruta_id) WHERE ended_at IS NULL;
CREATE INDEX study_items_seder ON study_items (seder_id) WHERE ended_at IS NULL;
