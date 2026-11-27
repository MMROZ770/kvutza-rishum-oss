-- סבב 10: חברותות לכל סדר, ורישום נוכחות מרשימת שמות בהודעה (סמס, וואטסאפ, העוזר והחיבורים).

-- ===== חברותות =====
-- כל זוג נשמר פעם אחת בלבד (student_a < student_b לפי המזהה), לכל סדר בנפרד, ומופיע אצל שני התלמידים.
-- תלמיד יכול ללמוד עם כמה חברותות באותו סדר, וחברותא שלו יכולה ללמוד רק איתו: זה נובע מהמבנה, בלי עותק לכל צד.
-- label: תווית רשות לזוג (גירסא, גאולה ומשיח), גם כשיש רק חברותא אחת בסדר.
-- הסרה אינה מוחקת: ended_at, כדי שההיסטוריה תישאר (גם של תלמידים שעזבו). זוג פעיל אחד לכל סדר.
CREATE TABLE chavrutas (
  id          bigserial PRIMARY KEY,
  seder_id    text NOT NULL REFERENCES sedarim(id),
  student_a   text NOT NULL REFERENCES students(id),
  student_b   text NOT NULL REFERENCES students(id),
  label       text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  ended_by    text,
  CHECK (student_a < student_b)
);
CREATE UNIQUE INDEX chavrutas_active_pair ON chavrutas (seder_id, student_a, student_b) WHERE ended_at IS NULL;
CREATE INDEX chavrutas_student_a ON chavrutas (student_a);
CREATE INDEX chavrutas_student_b ON chavrutas (student_b);

-- ===== מקור הרישום =====
-- NULL = טאבלט או מסך המחשב · sms / whatsapp = רשימה בהודעה · assistant = העוזר הפנימי · connector = Claude / ChatGPT
ALTER TABLE attendance_events ADD COLUMN source text;

-- ===== רשימת נוכחים בהודעה =====
-- משגיח (ובהרשאה גם רושם) שולח רשימה של מי שנכח. המערכת רושמת מיד ומחזירה אישור עם השמות שנרשמו.
-- תיקון בתשובה ("בלי X", "גם Y", "ביטול") נשמר כשורה חדשה עם parent_id של הרשימה המקורית.
-- marked: [{ studentId, status, lateMinutes, before: { status, lateMinutes } | null }] · removed: [{ studentId, restored }]
-- unknown: שמות שלא זוהו · ambiguous: [{ token, candidates: [studentId] }] · refused: [{ studentId, reason }] (זוהה ולא נרשם)
CREATE TABLE attendance_texts (
  id          bigserial PRIMARY KEY,
  parent_id   bigint REFERENCES attendance_texts(id),
  channel     text NOT NULL,
  phone       text,
  user_id     text NOT NULL REFERENCES users(id),
  body_enc    text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('list', 'add', 'remove', 'cancel')),
  seder_id    text REFERENCES sedarim(id),
  on_date     date,
  marked      jsonb NOT NULL DEFAULT '[]',
  removed     jsonb NOT NULL DEFAULT '[]',
  unknown     jsonb NOT NULL DEFAULT '[]',
  ambiguous   jsonb NOT NULL DEFAULT '[]',
  refused     jsonb NOT NULL DEFAULT '[]',
  reply       text,
  status      text NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'cancelled', 'failed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attendance_texts_user ON attendance_texts (user_id, created_at DESC);
CREATE INDEX attendance_texts_parent ON attendance_texts (parent_id);
CREATE INDEX attendance_texts_slot ON attendance_texts (on_date, seder_id);
