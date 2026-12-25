-- Issue 10780: an effect cancelled while its call runs holds its Issue's later effects back. The claim query looks for those
-- in every pass; there are a handful at most, among all the cancelled effects ever stored.
CREATE INDEX issue_effects_cancelled_claims ON factory.issue_effects (claimed_until)
  WHERE done_at IS NULL AND cancelled_at IS NOT NULL AND claimed_until IS NOT NULL;
