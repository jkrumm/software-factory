-- What an Errand is about, as its raiser named it (`--about`, stored as its words, lowercase and sorted): two open
-- Errands with the same need and the same words are one (`domains/errands/match.ts`). Errands raised without carry none.
ALTER TABLE factory.errands ADD COLUMN about text;
