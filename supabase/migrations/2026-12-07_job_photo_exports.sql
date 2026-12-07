-- 2026-12-07: job photo exports (Dropbox share link + "Download as PDF").
--
-- The `job-photos-export` edge function caches the job folder's Dropbox
-- shared link here so it is created once, not on every tap. `shared_url_path`
-- is the folder's path_lower when the link was made; if the folder is later
-- renamed the function re-checks the link instead of trusting a stale cache.
-- Written only by the service role (the table has no write policies).
--
-- The PDFs themselves go to the private `job-photos` bucket under
-- `exports/<job_id>/…` (service role writes; clients only ever get a signed
-- URL from the function). No schema needed for that.

begin;

alter table public.dropbox_job_folders
  add column if not exists shared_url text,
  add column if not exists shared_url_path text,
  add column if not exists shared_url_at timestamptz;

commit;
