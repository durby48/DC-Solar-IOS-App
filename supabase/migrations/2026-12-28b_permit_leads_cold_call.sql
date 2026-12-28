-- The leads imported from solar permit data in October 2026 become
-- "Cold Call" + "Solar Shield" (2026-12-28, Devon).
--
-- Two import batches, both commercial. Matched on the batch name's start and
-- end rather than the middle dot in it, so file encoding cannot break it.
-- Removed leads are tagged too, so a restored one comes back tagged. A tag
-- somebody already picked by hand is left alone, which also makes this safe to
-- run twice. No status, owner or note changes, and no notification fires
-- (the lead alerts watch assigned_to only).

begin;

update public.leads
   set tag_type = coalesce(tag_type, 'Cold Call'),
       tag_service = coalesce(tag_service, 'Solar Shield')
 where company = 'dc-solar'
   and (import_batch like 'MO commercial solar permits%Oct 2026'
        or import_batch like 'KC Commercial Solar All 323 Contacts%Oct 2026')
   and (tag_type is null or tag_service is null);

commit;
