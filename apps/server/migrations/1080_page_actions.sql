-- A page carries the buttons that answer it (an ntfy http action each); null on a page planned before they existed.
ALTER TABLE factory.checkpoint_pages ADD COLUMN actions jsonb;
