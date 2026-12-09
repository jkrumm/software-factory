-- A plan.md has a readable title; the plan read serves it. Expand only: a plan whose title is null is read again at the next sync (`knownBlobs`).
ALTER TABLE factory.plans ADD COLUMN title text;
