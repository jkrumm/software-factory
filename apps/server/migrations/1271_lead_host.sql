-- The lead host admission placed an attempt's lead on (`app/capacity-admit.ts`); NULL: the mini. The claim carries a copy
-- of it, since the mini's lead aim, pace and disk sums leave such a claim out.
ALTER TABLE factory.capacity_assignments ADD COLUMN host text;
ALTER TABLE factory.capacity_claims ADD COLUMN host text;
