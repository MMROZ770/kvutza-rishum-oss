-- סבב 12: קבלת תלמידים חדשים.
-- טופסי רישום והמלצה באתר הציבורי (talmidim.school.example), מעקב המועמדים עד "מאושר לשיבוץ", התאמת טפסים לאותו מועמד,
-- תכתובת עם המועמדים, והחיבור למשרד הגשמי. מועמד הופך לתלמיד רגיל (טבלת students) רק בהעברה למסד התלמידים.
-- בלי רישום ב־change_log: שום דבר כאן לא משנה נוכחות.

-- ===== הטפסים =====
-- draft: ההגדרה שעורכים בבונה השאלות · published: מה שהציבור רואה (NULL = עוד לא פורסם) · version עולה בכל פרסום.
-- הגדרה: { intro: { title, text }, done: { title, text }, items: [ { id, type, label, help, required, options, role, showIf, sensitive, ... } ] }
-- settings: { verify: 'start' | 'submit' | 'none', channels: ['sms','whatsapp','email'], editAfter: 'missing' | 'all' | 'none', closedText, showStatus }
CREATE TABLE adm_forms (
  id          text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('applicant', 'recommendation', 'other')),
  slug        text NOT NULL UNIQUE,
  title       text NOT NULL,
  draft       jsonb NOT NULL,
  published   jsonb,
  version     integer NOT NULL DEFAULT 0,
  is_open     boolean NOT NULL DEFAULT true,
  settings    jsonb NOT NULL DEFAULT '{}',
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- כל גרסה שפורסמה נשמרת: טופס שמולא בגרסה ישנה מוצג עם השאלות כפי שהיו אז
CREATE TABLE adm_form_versions (
  form_id      text NOT NULL REFERENCES adm_forms(id) ON DELETE CASCADE,
  version      integer NOT NULL,
  definition   jsonb NOT NULL,
  published_by text,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (form_id, version)
);

-- ===== המועמדים =====
-- no: מספר פנייה קצר (לשמות קבצים, לטלפון). stage: השלב שמוצג בלוח, מחושב מהעובדות שבשורה (src/adm-core.mjs), ואפשר לקבוע ידנית (stage_manual).
-- grade: אחת מעשר הדרגות (א+ א א- ב+ ב ב- ג+ ג ג- ד). decision: accepted | conditional | waitlist | rejected | withdrawn.
-- conditions: [{ id, kind: 'terms' | 'deposit' | 'other', text, blocks: 'placement' | 'none', status: 'open' | 'done' | 'waived', doneAt, doneBy, note, fileId }]
-- requests: בקשות השלמה מהמועמד: [{ id, text, items: [question ids], at, by, doneAt }]
-- track: דרך מי הלינה והתשלום: office = המשרד הגשמי · union = איגוד תלמידי הקבוצה · both · none
-- waiting_since: המועמד כתב לנו ועוד לא ענינו (מהרגע הזה). missing: מה חסר בתיק (קודים, מחושב).
CREATE SEQUENCE adm_applicant_no_seq START 1001;
CREATE TABLE adm_applicants (
  id            text PRIMARY KEY,
  no            integer NOT NULL DEFAULT nextval('adm_applicant_no_seq') UNIQUE,
  season        text NOT NULL,
  first_name    text NOT NULL DEFAULT '',
  last_name     text NOT NULL DEFAULT '',
  nickname      text,
  birth_date    date,
  phone         text,
  email         text,
  phones        text[] NOT NULL DEFAULT '{}',
  emails        text[] NOT NULL DEFAULT '{}',
  father_name   text,
  mother_name   text,
  father_email  text,
  mother_email  text,
  father_phone  text,
  mother_phone  text,
  city          text,
  country       text,
  yeshiva       text,
  yeshiva_id    text,
  photo_file    text,
  details       jsonb NOT NULL DEFAULT '{}',
  stage         text NOT NULL DEFAULT 'applied',
  stage_manual  boolean NOT NULL DEFAULT false,
  grade         text CHECK (grade IN ('א+', 'א', 'א-', 'ב+', 'ב', 'ב-', 'ג+', 'ג', 'ג-', 'ד')),
  grade_note    text,
  graded_by     text,
  graded_at     timestamptz,
  grade_hint    text,
  decision      text CHECK (decision IN ('accepted', 'conditional', 'waitlist', 'rejected', 'withdrawn')),
  decision_note text,
  decided_by    text,
  decided_at    timestamptz,
  conditions    jsonb NOT NULL DEFAULT '[]',
  requests      jsonb NOT NULL DEFAULT '[]',
  track         text CHECK (track IN ('office', 'union', 'both', 'none')),
  office_accepted_at timestamptz,
  office_accepted_by text,
  union_reported_at  timestamptz,
  union_reported_by  text,
  arrived_at    timestamptz,
  arrived_by    text,
  assembly_at   timestamptz,
  assembly_by   text,
  assembly_phone text,
  intro_file    text,
  approved_at   timestamptz,
  approved_by   text,
  hold          boolean NOT NULL DEFAULT false,
  hold_note     text,
  student_id    text,
  handed_at     timestamptz,
  handed_by     text,
  assigned_to   text,
  waiting_since timestamptz,
  last_in_at    timestamptz,
  last_out_at   timestamptz,
  missing       text[] NOT NULL DEFAULT '{}',
  tags          text[] NOT NULL DEFAULT '{}',
  note          text,
  merged_into   text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX adm_applicants_season ON adm_applicants (season, stage) WHERE merged_into IS NULL;
CREATE INDEX adm_applicants_waiting ON adm_applicants (waiting_since) WHERE waiting_since IS NOT NULL;
CREATE INDEX adm_applicants_student ON adm_applicants (student_id) WHERE student_id IS NOT NULL;
CREATE INDEX adm_applicants_birth ON adm_applicants (birth_date);

-- ===== טפסים שמולאו (שאלון של מועמד, המלצה של ראש ישיבה) =====
-- answers: { מזהה שאלה: ערך } · secret_answers: תשובות לשאלות שסומנו "רגיש", מוצפנות במפתח הפנימי של המערכת
-- ident: הפרטים המזהים שחולצו מהתשובות לפי תפקיד השדה, מנורמלים להתאמה: { firstName, lastName, birthDate, phones: [], emails: [], yeshiva, ... }
-- contacts: [{ kind: 'phone' | 'email', value, verifiedAt, via }] · link_state: איך הטופס שויך למועמד
CREATE TABLE adm_submissions (
  id            text PRIMARY KEY,
  form_id       text NOT NULL REFERENCES adm_forms(id),
  form_version  integer NOT NULL,
  season        text NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'withdrawn')),
  answers       jsonb NOT NULL DEFAULT '{}',
  secret_answers text,
  ident         jsonb NOT NULL DEFAULT '{}',
  contacts      jsonb NOT NULL DEFAULT '[]',
  applicant_id  text REFERENCES adm_applicants(id),
  link_state    text NOT NULL DEFAULT 'none' CHECK (link_state IN ('none', 'auto', 'confirmed', 'pending', 'unmatched')),
  source        text NOT NULL DEFAULT 'public' CHECK (source IN ('public', 'staff', 'import', 'invite')),
  invite_id     text,
  recommender_id text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  submitted_at  timestamptz
);
CREATE INDEX adm_submissions_applicant ON adm_submissions (applicant_id);
CREATE INDEX adm_submissions_form ON adm_submissions (form_id, status, season);
CREATE INDEX adm_submissions_link ON adm_submissions (link_state) WHERE status = 'submitted';

-- ===== קבצים: תמונה של מועמד, קובץ שצורף לתשובה, טופס היכרות סרוק, מסמך של תנאי, תמונה מהמשרד =====
CREATE TABLE adm_files (
  id            text PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('answer', 'photo', 'intro', 'condition', 'office', 'attachment')),
  submission_id text,
  applicant_id  text,
  question_id   text,
  filename      text NOT NULL,
  mime          text NOT NULL,
  size          integer NOT NULL,
  bytes         bytea NOT NULL,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX adm_files_submission ON adm_files (submission_id);
CREATE INDEX adm_files_applicant ON adm_files (applicant_id);

-- ===== האתר הציבורי: קודי אימות, חיבורים וקישורים אישיים =====
-- הקוד והמפתחות נשמרים רק כגיבוב (sha256). target: המספר או הכתובת המנורמלים.
CREATE TABLE adm_codes (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('phone', 'email')),
  target      text NOT NULL,
  channel     text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX adm_codes_target ON adm_codes (target, created_at DESC);

-- חיבור של ממלא טופס: נוצר אחרי אימות של טלפון או מייל (או פתיחת קישור אישי שנשלח אליהם)
CREATE TABLE adm_sessions (
  key_hash      text PRIMARY KEY,
  contact_kind  text NOT NULL CHECK (contact_kind IN ('phone', 'email', 'invite')),
  contact_value text NOT NULL,
  invite_id     text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX adm_sessions_expires ON adm_sessions (expires_at);

-- קישור אישי: המשך מילוי (resume), הזמנה לראש ישיבה למלא המלצות (invite), תצוגה מקדימה של טיוטת טופס (preview)
CREATE TABLE adm_links (
  token_hash    text PRIMARY KEY,
  purpose       text NOT NULL CHECK (purpose IN ('resume', 'invite', 'preview')),
  submission_id text,
  contact_kind  text,
  contact_value text,
  invite_id     text,
  form_id       text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  opened_at     timestamptz
);

-- ===== ממליצים (ראשי ישיבות ואנשי צוות של הישיבות) והזמנות להמלצה =====
-- trusted: ממליץ שההנהלה מכירה. המלצה שהגיעה מטלפון או מייל שלא מופיע כאן מסומנת "ממליץ לא מוכר" וממתינה לבדיקה.
CREATE TABLE adm_recommenders (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  role        text,
  yeshiva     text,
  yeshiva_id  text,
  phones      text[] NOT NULL DEFAULT '{}',
  emails      text[] NOT NULL DEFAULT '{}',
  trusted     boolean NOT NULL DEFAULT true,
  note        text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- הזמנה: קישור אישי לממליץ עם רשימת המועמדים שמבקשים ממנו המלצה עליהם (ההמלצות משויכות לבד, בלי התאמה)
CREATE TABLE adm_invites (
  id             text PRIMARY KEY,
  season         text NOT NULL,
  recommender_id text REFERENCES adm_recommenders(id),
  applicant_ids  text[] NOT NULL DEFAULT '{}',
  note           text,
  created_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  last_opened_at timestamptz,
  revoked_at     timestamptz
);

-- ===== המשרד הגשמי: מה שנקרא מהאתר שלהם =====
-- id: המזהה אצלם. data: הפרטים כפי שהתקבלו. ident: מנורמל להתאמה. state: המצב אצלם (applied | accepted | ...).
CREATE TABLE adm_office_records (
  id           text PRIMARY KEY,
  season       text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}',
  ident        jsonb NOT NULL DEFAULT '{}',
  state        text,
  photo_file   text,
  applicant_id text REFERENCES adm_applicants(id),
  link_state   text NOT NULL DEFAULT 'none' CHECK (link_state IN ('none', 'auto', 'confirmed', 'pending', 'unmatched')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  accept_sent_at timestamptz,
  accept_sent_by text
);
CREATE INDEX adm_office_applicant ON adm_office_records (applicant_id);

-- ===== הצעות התאמה שממתינות להחלטה של מנהל =====
-- kind: submission = טופס שאולי שייך למועמד · office = רשומה מהמשרד · duplicate = שני מועמדים שנראים אותו אדם (source_id = המועמד השני)
-- reasons: [{ field, kind: 'equal' | 'close' | 'differs', a, b, weight }]
CREATE TABLE adm_suggestions (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('submission', 'office', 'duplicate')),
  source_id    text NOT NULL,
  applicant_id text NOT NULL REFERENCES adm_applicants(id) ON DELETE CASCADE,
  score        numeric NOT NULL,
  reasons      jsonb NOT NULL DEFAULT '[]',
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'rejected')),
  decided_by   text,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, source_id, applicant_id)
);
CREATE INDEX adm_suggestions_open ON adm_suggestions (status) WHERE status = 'open';

-- ===== ההיסטוריה של כל מועמד =====
-- actor: staff | applicant | recommender | system | office · kind: למשל submission.received, grade.set, decision.set, message.sent
CREATE TABLE adm_events (
  id           bigserial PRIMARY KEY,
  applicant_id text NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  actor        text NOT NULL DEFAULT 'staff',
  user_id      text,
  kind         text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX adm_events_applicant ON adm_events (applicant_id, at DESC);

-- ===== תכתובת =====
-- כל הודעה שיצאה מהמודול אל מועמד, וכל הודעה שנכנסה ממנו וזוהתה (מייל, סמס, וואטסאפ, או שאלה מהאתר).
-- direction: out | in · channel: email | sms | whatsapp | site | note · status: queued | sent | failed | received
-- handled_at: להודעה נכנסת: טופלה (נענתה או סומנה "לא דורש תשובה")
CREATE TABLE adm_messages (
  id           bigserial PRIMARY KEY,
  applicant_id text NOT NULL,
  direction    text NOT NULL CHECK (direction IN ('out', 'in')),
  channel      text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'site', 'note')),
  address      text,
  subject      text,
  body         text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'sent' CHECK (status IN ('queued', 'sent', 'failed', 'received')),
  error        text,
  template_id  text,
  batch_id     text,
  external_ref text,
  sent_by      text,
  at           timestamptz NOT NULL DEFAULT now(),
  handled_at   timestamptz,
  handled_by   text
);
CREATE INDEX adm_messages_applicant ON adm_messages (applicant_id, at DESC);
CREATE UNIQUE INDEX adm_messages_ref ON adm_messages (channel, external_ref) WHERE external_ref IS NOT NULL;

-- תבניות הודעה לפי שלב. trigger: אירוע שבו התבנית מוצעת (או נשלחת לבד כש־auto פעיל): submitted, recommendation, accepted, conditional, ...
CREATE TABLE adm_templates (
  id          text PRIMARY KEY,
  title       text NOT NULL,
  trigger     text,
  channels    text[] NOT NULL DEFAULT '{email}',
  subject     text,
  body        text NOT NULL,
  auto        boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  sort        integer NOT NULL DEFAULT 0,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
