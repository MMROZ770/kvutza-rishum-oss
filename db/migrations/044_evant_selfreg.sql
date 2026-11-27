-- round 11 (bot-selfreg): a number that registers in Evant by itself (self-registration into a watched Evant group) goes to the student's
-- card. One row per Evant contact and number, so every member is handled once, by the poll or by Evant's "Join Organization" webhook:
-- applied to the card, already there, written in a note, waiting for review (with the candidate students), dismissed, or a member who was
-- in the group before it was watched (baseline). The settings are in settings.bot2.selfreg; the code is src/evant-selfreg.mjs.

CREATE TABLE evant_selfreg (
  id          bigserial PRIMARY KEY,
  contact_id  bigint NOT NULL,                   -- the Evant contact (user id)
  phone       text   NOT NULL DEFAULT '',        -- its number (E.164) when it was seen; another number of the same contact later = a new row
  group_id    bigint,                            -- the watched Evant group it was seen in
  name        text,                              -- the name as typed in Evant (untrusted data, shown as text only)
  source      text   NOT NULL DEFAULT 'poll' CHECK (source IN ('poll', 'webhook')),
  state       text   NOT NULL DEFAULT 'working' CHECK (state IN ('working', 'baseline', 'applied', 'same', 'noted', 'review', 'dismissed')),
  reason      text,                              -- why it waits for review: ambiguous, weak, none, place, owned, slots, policy, busy, bad-phone, changed, gone, error
  student_id  text,                              -- the student it was applied to (or found for, in review)
  candidates  jsonb  NOT NULL DEFAULT '[]',      -- [{ studentId, score, mismatch }] for the review list
  detail      jsonb,                             -- what changed (field, before, after), the score and place words, the Evant group mapping
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  text,                              -- who applied or dismissed it on the screen (NULL = by itself)
  decided_at  timestamptz,
  UNIQUE (contact_id, phone)
);
CREATE INDEX evant_selfreg_review_idx ON evant_selfreg (id) WHERE state = 'review';
CREATE INDEX evant_selfreg_recent_idx ON evant_selfreg (updated_at);
