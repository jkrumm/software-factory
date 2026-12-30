-- A page the ntfy line took is withdrawn from the phone and the Mac once its checkpoint is no longer open. Both stay null
-- on rows from before, so nothing old is cleared.
ALTER TABLE factory.checkpoint_pages
  ADD COLUMN ntfy_at timestamptz,
  ADD COLUMN cleared_at timestamptz;

CREATE INDEX checkpoint_pages_to_clear ON factory.checkpoint_pages (ntfy_at)
  WHERE ntfy_at IS NOT NULL AND cleared_at IS NULL;
