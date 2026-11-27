-- Scheduled sends for every channel (HANDOFF-web task 4.13, stage 1, 2026-11-25). The bot's queue of migration 041
-- (scheduled_sends) becomes the one queue of the system: a bulk message, an SMS, a WhatsApp message or an e-mail, from a
-- screen, the assistant, MCP or the bot. The stored request is the same request the screen sends today, with a time; at that
-- time it runs once through the same route, in the name of the one who scheduled it (src/send-queue.mjs).
-- Nothing is deleted here: new columns, two new states, a table for the attachments of a scheduled e-mail, and the
-- per-recipient "sending" state of a bulk message (so after a restart only that recipient is "uncertain").

-- the states: + uncertain (maybe went out: never again by itself), late (the server was down at its time, more than the allowed delay)
ALTER TABLE scheduled_sends DROP CONSTRAINT IF EXISTS scheduled_sends_status_check;
ALTER TABLE scheduled_sends ADD CONSTRAINT scheduled_sends_status_check
  CHECK (status IN ('scheduled', 'sending', 'sent', 'failed', 'uncertain', 'late', 'cancelled'));

ALTER TABLE scheduled_sends ADD COLUMN channel text CHECK (channel IN ('sms', 'whatsapp', 'email', 'bulk'));
-- where it was scheduled; the rows that exist are the bot's
ALTER TABLE scheduled_sends ADD COLUMN source text NOT NULL DEFAULT 'bot' CHECK (source IN ('screen', 'ai', 'mcp', 'bot'));
ALTER TABLE scheduled_sends ALTER COLUMN source SET DEFAULT 'screen';
ALTER TABLE scheduled_sends ADD COLUMN student_ids text[] NOT NULL DEFAULT '{}';     -- for the student's card and the scope
ALTER TABLE scheduled_sends ADD COLUMN recipient_count integer NOT NULL DEFAULT 0;
ALTER TABLE scheduled_sends ADD COLUMN preview text;                                   -- the start of the text, for the list
-- a bulk message: the recipients, addresses and personal fields as computed when it was scheduled (or last edited)
ALTER TABLE scheduled_sends ADD COLUMN plan jsonb;
ALTER TABLE scheduled_sends ADD COLUMN attempts integer NOT NULL DEFAULT 0;                -- of this version (an edit starts again)
-- every call of its route, never reset (also not by an edit): each one sends with a key of its own, derived from this number
ALTER TABLE scheduled_sends ADD COLUMN send_seq integer NOT NULL DEFAULT 0;
ALTER TABLE scheduled_sends ADD COLUMN next_attempt_at timestamptz;                    -- a retry is due then (NULL: due at send_at)
ALTER TABLE scheduled_sends ADD COLUMN claimed_at timestamptz;                         -- taken by a server (status sending)
ALTER TABLE scheduled_sends ADD COLUMN started_at timestamptz;                         -- its route was called
ALTER TABLE scheduled_sends ADD COLUMN finished_at timestamptz;                        -- sent / failed / uncertain / late / cancelled
ALTER TABLE scheduled_sends ADD COLUMN message_ref text;                               -- the message that was sent, for its details
ALTER TABLE scheduled_sends ADD COLUMN frozen_at timestamptz;                          -- when the recipients and fields were taken
ALTER TABLE scheduled_sends ADD COLUMN edited_by text;
ALTER TABLE scheduled_sends ADD COLUMN edited_at timestamptz;

UPDATE scheduled_sends SET channel = CASE WHEN route = 'POST /api/evant/phone-send' THEN 'sms' ELSE 'bulk' END,
  frozen_at = created_at, finished_at = COALESCE(sent_at, cancelled_at);
ALTER TABLE scheduled_sends ALTER COLUMN channel SET NOT NULL;

CREATE INDEX scheduled_sends_next ON scheduled_sends ((COALESCE(next_attempt_at, send_at))) WHERE status = 'scheduled';
CREATE INDEX scheduled_sends_claimed ON scheduled_sends (claimed_at) WHERE status = 'sending';
CREATE INDEX scheduled_sends_students ON scheduled_sends USING gin (student_ids);

-- The attachments of a scheduled e-mail, encrypted with the system's key until it is sent (up to 15MB a message).
-- The temporary copy (content_enc) is emptied 7 days after the message was sent or cancelled; the name, type and size stay.
CREATE TABLE scheduled_send_files (
  id                bigserial PRIMARY KEY,
  scheduled_send_id bigint NOT NULL REFERENCES scheduled_sends(id),
  name              text NOT NULL,
  mime              text NOT NULL,
  size              integer NOT NULL,
  content_enc       bytea,
  purged_at         timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scheduled_send_files_of ON scheduled_send_files (scheduled_send_id);

-- a bulk message that went out from the queue ("נשלחה בתזמון")
ALTER TABLE messages ADD COLUMN scheduled_send_id bigint;
-- a bulk message whose recipients are each marked "sending" just before they are sent: after a restart it goes on from the next
-- one. A message from before, or a single reply, is not resumed (what was not marked is uncertain, as before).
ALTER TABLE messages ADD COLUMN resumable boolean NOT NULL DEFAULT false;

-- A recipient of a bulk message is "sending" from the moment just before it is sent: after a restart only that one is "uncertain"
-- and the others go on by themselves. The subject and the WhatsApp template's fields of each recipient are kept as they were
-- filled in (a scheduled message keeps the fields of the moment it was scheduled).
ALTER TABLE message_recipients DROP CONSTRAINT IF EXISTS message_recipients_status_check;
ALTER TABLE message_recipients ADD CONSTRAINT message_recipients_status_check
  CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'uncertain', 'skipped', 'waiting'));
ALTER TABLE message_recipients ADD COLUMN subject text;
ALTER TABLE message_recipients ADD COLUMN params jsonb;
