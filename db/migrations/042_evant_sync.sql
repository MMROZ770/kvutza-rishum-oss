-- round 11 P3: a student's phone updated from the staff channel of the bot, with the Evant contact and its groups.
-- One job per confirmed proposal (one code for the whole batch). Every student in it is one item with its own steps:
-- save the phone in rishum -> create or verify the Evant contact -> add the mapped groups -> soft-delete the old contact.
-- Each step is written down as it happens, so an interrupted job resumes from where it stopped, or says exactly what is left.

CREATE TABLE evant_sync_jobs (
  id          bigserial PRIMARY KEY,
  key         text NOT NULL UNIQUE,              -- the proposal's key (a UUID): confirming the same code again resumes this job
  kind        text NOT NULL DEFAULT 'student_phones',
  state       text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'stopped', 'done', 'dropped')),
  evant       boolean NOT NULL DEFAULT true,     -- the Evant steps were on when the job was made
  created_by  text,
  via         text,                              -- sms / whatsapp / app / mcp
  error       text,                              -- why it stopped last (short)
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX evant_sync_jobs_open_idx ON evant_sync_jobs (created_by, id) WHERE state IN ('open', 'stopped');

CREATE TABLE evant_sync_items (
  job_id      bigint NOT NULL REFERENCES evant_sync_jobs(id) ON DELETE CASCADE,
  pos         int    NOT NULL,
  student_id  text   NOT NULL,
  plan        jsonb  NOT NULL,                   -- what was shown in the proposal: old and new phone, extra phone, groups, contacts
  stage       text   NOT NULL DEFAULT 'save' CHECK (stage IN ('save', 'contact', 'groups', 'old', 'done')),
  state       text   NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'stopped', 'done', 'dropped')),
  contact_id  bigint,                            -- the Evant contact of the new number, once created or found
  steps       jsonb  NOT NULL DEFAULT '[]',      -- the journal: [{ step, at, detail }]
  error       text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, pos)
);
-- one unfinished phone update per student at a time (a second one waits until the first is resumed, finished or dropped)
CREATE UNIQUE INDEX evant_sync_items_active_idx ON evant_sync_items (student_id) WHERE state IN ('open', 'stopped');
