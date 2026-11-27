-- Round 22, registration groups: the admin and the manager create a group, rename it, and mark it a test group.
-- A test group's students are left out of every list, summary, report, sheet, the bot and the automatic messages of the staff.
-- Only the Google Play reviewer account (src/play-reviewer.mjs) and whoever picks the group in a filter see them
-- (src/test-groups.mjs). No data is deleted or rewritten here: one new column, false for every existing group.
ALTER TABLE registration_groups ADD COLUMN is_test boolean NOT NULL DEFAULT false;
