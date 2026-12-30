-- Set when the attempt ended because its lead host was silent past its allowance; cleared once the host came back and its
-- newer save was collected and its container removed (`app/leads-silence.ts`).
ALTER TABLE factory.lead_attempts ADD COLUMN outlived_at timestamptz;
