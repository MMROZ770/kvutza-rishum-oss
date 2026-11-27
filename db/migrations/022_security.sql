-- סבב 10, אבטחה: מפתחות גישה (טביעת אצבע / Face ID / מפתח במחשב), חיבורים פעילים עם יציאה מרחוק, ותפקיד "קריאה בלבד".

-- תפקיד חדש: קריאה בלבד
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'mashgiach', 'rav_kita', 'registrar', 'readonly'));

-- מזהה אקראי של המשתמש עבור מפתחות הגישה (user handle). לא שם, לא מייל: רק בתים אקראיים.
ALTER TABLE users ADD COLUMN webauthn_handle text;
CREATE UNIQUE INDEX users_webauthn_handle ON users (webauthn_handle) WHERE webauthn_handle IS NOT NULL;

-- מפתחות גישה (WebAuthn). נשמר רק המפתח הציבורי; המפתח הפרטי לא יוצא מהמכשיר של המשתמש.
CREATE TABLE passkeys (
  id            text PRIMARY KEY,
  user_id       text NOT NULL REFERENCES users(id),
  credential_id text NOT NULL UNIQUE,             -- base64url, כפי שהדפדפן מחזיר
  public_key    jsonb NOT NULL,                   -- JWK
  alg           int NOT NULL,                     -- COSE: ‎-7 ES256, ‎-8 EdDSA, ‎-257 RS256
  sign_count    bigint NOT NULL DEFAULT 0,
  transports    text[] NOT NULL DEFAULT '{}',
  name          text NOT NULL,
  aaguid        text,
  backed_up     boolean NOT NULL DEFAULT false,   -- מסונכרן בענן (מפתח שעובר בין המכשירים של המשתמש)
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_ua    text,
  last_used_at  timestamptz
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- אתגרים חד־פעמיים לרישום ולכניסה עם מפתח גישה. נשמרים בשרת עם תוקף קצר.
CREATE TABLE webauthn_challenges (
  id         text PRIMARY KEY,
  challenge  text NOT NULL,
  purpose    text NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id    text,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- חיבורים: מאיזה דפדפן ומכשיר, איך נכנסו, מתי נראו לאחרונה, ויציאה מרחוק.
-- revoked_at: מישהו ניתק את החיבור מרחוק. ended_at נקבע כשהמכשיר פונה לשרת בפעם הראשונה אחרי זה
-- (טאבלט שהיה בלי אינטרנט ממשיך לרשום, והרישומים שלו עד הרגע הזה נשארים תקפים, אלא אם המכשיר עצמו בוטל).
ALTER TABLE sessions ADD COLUMN user_agent text;
ALTER TABLE sessions ADD COLUMN ip text;
ALTER TABLE sessions ADD COLUMN method text;
ALTER TABLE sessions ADD COLUMN passkey_id text;
ALTER TABLE sessions ADD COLUMN last_seen_at timestamptz;
ALTER TABLE sessions ADD COLUMN revoked_at timestamptz;
ALTER TABLE sessions ADD COLUMN revoked_by text;
CREATE INDEX sessions_user_open ON sessions (user_id) WHERE ended_at IS NULL;
