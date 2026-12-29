-- The tier and effort a chat is set to (both or neither; null: the factory's own choice), and what each agent started on.
ALTER TABLE factory.threads
  ADD COLUMN tier text,
  ADD COLUMN effort text,
  ADD CONSTRAINT threads_seat_whole CHECK ((tier IS NULL) = (effort IS NULL));
ALTER TABLE factory.thread_sessions
  ADD COLUMN tier text,
  ADD COLUMN effort text,
  -- it was started to go on with the talk of the one before, so the two are no change of agent
  ADD COLUMN continues boolean NOT NULL DEFAULT false;
