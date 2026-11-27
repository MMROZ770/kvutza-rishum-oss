-- חיבור של עוזרי AI חיצוניים (Claude, ChatGPT) למערכת, בפרוטוקול MCP.
-- החיבור פועל בשם משתמש מסוים של המערכת, עם ההרשאות שלו בלבד, וכל פעולה נרשמת ביומן.
-- במסד נשמרים רק גיבובים (SHA-256) של הקודים והמפתחות, לא הערכים עצמם.

-- תוכנות שנרשמו כדי לבקש חיבור (רישום דינמי לפי OAuth). רישום לבדו לא נותן שום גישה.
CREATE TABLE oauth_clients (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- קוד חד־פעמי שנוצר אחרי שהמשתמש אישר את החיבור במסך המערכת. תקף כמה דקות.
CREATE TABLE oauth_codes (
  code_hash    text PRIMARY KEY,
  client_id    text NOT NULL REFERENCES oauth_clients(id),
  user_id      text NOT NULL REFERENCES users(id),
  redirect_uri text NOT NULL,
  challenge    text NOT NULL,
  resource     text,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

-- חיבורים פעילים. kind: oauth = חיבור שאושר במסך (Claude, ChatGPT) · personal = מפתח אישי לכלי שתומך בכותרת Authorization.
CREATE TABLE mcp_tokens (
  id                text PRIMARY KEY,
  kind              text NOT NULL CHECK (kind IN ('oauth', 'personal')),
  user_id           text NOT NULL REFERENCES users(id),
  session_id        text NOT NULL REFERENCES sessions(id),
  client_id         text,
  client_name       text NOT NULL,
  access_hash       text NOT NULL UNIQUE,
  access_expires_at timestamptz,
  refresh_hash      text UNIQUE,
  prev_refresh_hash text,
  rotated_at        timestamptz,
  code_hash         text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_used_at      timestamptz,
  revoked_at        timestamptz
);
CREATE INDEX mcp_tokens_user ON mcp_tokens (user_id) WHERE revoked_at IS NULL;
CREATE INDEX mcp_tokens_prev ON mcp_tokens (prev_refresh_hash) WHERE prev_refresh_hash IS NOT NULL;

-- תקצירי מסמכים נשמרים גם למסמכים שנקראים מהאזור האישי (טופסי רישום), שאינם בטבלת המסמכים של המערכת
ALTER TABLE document_digests DROP CONSTRAINT IF EXISTS document_digests_document_id_fkey;
