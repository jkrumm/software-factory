-- What a lead on another machine asked for and the relay refused (`app/relay.ts`), a count per program: a read of it says
-- which program such leads miss most.
ALTER TABLE factory.lead_attempts ADD COLUMN relay_missed jsonb NOT NULL DEFAULT '{}';
