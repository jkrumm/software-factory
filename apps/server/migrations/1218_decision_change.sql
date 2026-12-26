-- The owner can change any answered Decision: the first answer stays, these say what holds now. Expand only.
ALTER TABLE factory.decisions
  ADD COLUMN IF NOT EXISTS hold text,
  ADD COLUMN IF NOT EXISTS changed_to text,
  ADD COLUMN IF NOT EXISTS changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS changed_note text,
  ADD COLUMN IF NOT EXISTS changed_by text,
  ADD COLUMN IF NOT EXISTS changes integer NOT NULL DEFAULT 0,
  -- the option the lead, or the filed Issue, was last told; null before the first
  ADD COLUMN IF NOT EXISTS change_told text,
  ADD COLUMN IF NOT EXISTS change_issue text;

-- The answer that holds, named once for every read: the owner's change, else the first answer.
ALTER TABLE factory.decisions
  ADD COLUMN IF NOT EXISTS holding_answer text GENERATED ALWAYS AS (coalesce(changed_to, answer)) STORED;
