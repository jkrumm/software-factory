-- The machine an attempt's lead runs on: a step host's name, null for the mini (never the word).
ALTER TABLE factory.lead_attempts ADD COLUMN host text CHECK (host <> 'mini');
