-- A session started again on another account stores that account before the start, which can answer an error and still bring
-- the session up (`app/leads-note.ts` reviveAndTell). `moved_from` keeps the account it left until a start is known to run, so
-- a retry still says the lead moved.
ALTER TABLE factory.lead_attempts
  ADD COLUMN moved_from text;
