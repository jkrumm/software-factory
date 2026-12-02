-- The program an attempt's lead ran on (a `LeadProgram` profile id), for the session read. Set with the seat when the lead
-- starts; null is Claude Code, the only program before role rows could name one. Expand only, no word list (migration 1099).
ALTER TABLE factory.lead_attempts ADD COLUMN program text;
