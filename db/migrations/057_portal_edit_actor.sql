-- Who made an edit of details in the portal, by the student's card, and for an edit that came from the old portal also who made
-- it there, when, and the last decision on it there (HANDOFF-web, task 4.7, 2026-11-25).
-- actor_roles: student / father / mother / parent (the parents' extra phone: a parent, not known which one) / staff / unknown.
--   An array, because an edit imported from the old portal before this migration may join fields that two people wrote there.
-- legacy: only on an edit from the old portal (viewer_kind = 'legacy'): { changeId, actor, actorKind, at, decision, decidedBy,
--   decidedAt, fields? }, as read from public.portal_changes and public.portal_change_decisions. Those tables are only read:
--   nothing in them is written or changed, here or in the server.
-- The edits saved before this migration: the role follows from who signed in (relation), and for a parent from his address or
-- phone on the family. Edits from the old portal imported before it are completed once by the server (src/portal-legacy.mjs).
-- No data is deleted or rewritten here: two new columns, filled in for the rows that already exist.
ALTER TABLE portal_edits ADD COLUMN actor_roles text[] NOT NULL DEFAULT '{}'
  CHECK (actor_roles <@ ARRAY['student', 'father', 'mother', 'parent', 'staff', 'unknown']::text[]);
ALTER TABLE portal_edits ADD COLUMN legacy jsonb;

UPDATE portal_edits e SET actor_roles = ARRAY[CASE
    WHEN e.relation IN ('student', 'staff') THEN e.relation
    WHEN e.relation = 'parent' THEN COALESCE((SELECT CASE
        WHEN e.viewer_kind = 'email' AND lower(trim(f.father_email)) = e.viewer THEN 'father'
        WHEN e.viewer_kind = 'email' AND lower(trim(f.mother_email)) = e.viewer THEN 'mother'
        WHEN e.viewer_kind = 'phone' AND regexp_replace(regexp_replace(COALESCE(f.father_phone, ''), '\D', '', 'g'), '^1(\d{10})$', '\1') = e.viewer THEN 'father'
        WHEN e.viewer_kind = 'phone' AND regexp_replace(regexp_replace(COALESCE(f.mother_phone, ''), '\D', '', 'g'), '^1(\d{10})$', '\1') = e.viewer THEN 'mother'
      END FROM families f WHERE f.id = e.family_id), 'parent')
    ELSE 'unknown' END]
  WHERE e.viewer_kind <> 'legacy';
