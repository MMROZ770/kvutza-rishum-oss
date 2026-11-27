-- round 15: a document from the old portal's archive can be deleted from the registration system (the user asked: the
-- registration system controls them). The file itself stays in public.portal_documents (one copy, never written from here);
-- it is hidden everywhere, here and in the parents' portal, and an admin can restore it from the recycle bin.
ALTER TABLE document_overrides ADD COLUMN deleted_at timestamptz;
-- the recycle bin takes the new kind (restore = shown again)
ALTER TABLE recycle_bin DROP CONSTRAINT IF EXISTS recycle_bin_kind_check;
ALTER TABLE recycle_bin ADD CONSTRAINT recycle_bin_kind_check CHECK (kind IN ('student', 'document', 'note', 'status', 'photo', 'portal-document'));
