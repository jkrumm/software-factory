-- `mini`: every later lead of the Issue starts on the mini (`moved_host`, folded from the events); NULL: any machine.
ALTER TABLE factory.issues ADD COLUMN pinned text;
