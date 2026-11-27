-- round 11 P1/P2: messages from the staff (rabbis') channel of the bot.

-- Every send to Evant groups (now or scheduled in Evant) and to one phone (self, a staff member, a typed number),
-- with Evant's receipt. One row per send key: a retry of the same confirmed request never sends twice.
CREATE TABLE staff_sends (
  id              bigserial PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('group', 'phone')),
  created_by      text NOT NULL,
  groups          integer[],                 -- Evant group ids (kind group)
  group_names     text[],                    -- the names as they were in the allowlist at that moment
  phone           text,                      -- kind phone, international (+1... / +972...)
  body            text NOT NULL,
  signature       text NOT NULL DEFAULT 'default' CHECK (signature IN ('default', 'omit', 'custom')),
  send_at         timestamptz,               -- scheduled in Evant (groups only); NULL = sent at once
  status          text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'scheduled', 'failed', 'uncertain')),
  evant_id        text,                      -- Evant's message_log_id, when it answered with one
  contact_created boolean NOT NULL DEFAULT false,
  error           text,
  idempotency_key text NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_sends_by ON staff_sends (created_by, created_at DESC);

-- Personal messages scheduled in rishum (Evant schedules only to groups). At send_at the stored route call runs once,
-- in the name of the one who scheduled it and with his permissions at that moment; never on Shabbat or Yom Tov.
CREATE TABLE scheduled_sends (
  id              bigserial PRIMARY KEY,
  created_by      text NOT NULL,
  route           text NOT NULL,
  body            jsonb NOT NULL,
  summary         text NOT NULL,
  send_at         timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sending', 'sent', 'failed', 'cancelled')),
  result          jsonb,
  error           text,
  idempotency_key text NOT NULL UNIQUE,
  cancelled_by    text,
  cancelled_at    timestamptz,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scheduled_sends_due ON scheduled_sends (send_at) WHERE status = 'scheduled';
CREATE INDEX scheduled_sends_by ON scheduled_sends (created_by, send_at DESC);

-- The signature choice of one message of POST /api/messages/send ({ signatureMode, signatureReason, customSignature }),
-- applied when its SMS go out (the Evant connector adds the yeshiva's signature unless told otherwise).
ALTER TABLE messages ADD COLUMN send_opts jsonb;
