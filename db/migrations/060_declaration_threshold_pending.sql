-- Round 23 (#61, the signature rule, 2026-11-25): a declaration signed on a device while some of its marks were still on their way
-- (queued) is kept by the server without the threshold check, so the device never drops it.
-- threshold_pending: such a declaration arrived while the group's marks on the server were below the group's declaration threshold.
-- It holds only once the group's marks in that seder reach the threshold (src/declaration-rule.mjs); until then the seder waits for
-- an approval afterwards like an unsigned one. Every other declaration passed the threshold check when it was signed and holds as
-- before, whatever the threshold or the group's size later.
-- No data is deleted or rewritten: one new column, false for every declaration that exists.
ALTER TABLE seder_declarations ADD COLUMN threshold_pending boolean NOT NULL DEFAULT false;
