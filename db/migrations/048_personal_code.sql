-- round 16: the "personal code" (formerly the registrar code) for every role. One setting per user decides both whether he may
-- sign in with it offline on the managed tablets and whether his name is listed on their code screen. On by default; the admin
-- turns it off for a user in the users screen. The prompt to choose a code can be put off for 30 days ("another time").
ALTER TABLE users ADD COLUMN personal_code_allowed boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN personal_code_prompt_after timestamptz;
