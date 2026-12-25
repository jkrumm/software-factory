-- A handed-back Errand can come back: `factory errand return` stores a new row that names the closed one (`returns`),
-- with every field that one has. `exchange` is what was said on the way, oldest first, at most six: {who, at, words}.
-- `unwaited`: a return that records no wait on its Issue, so the desk pass leaves it open. The release before this
-- one reads such a row as an ordinary Errand (and may close an unwaited one of an Issue).
ALTER TABLE factory.errands
  ADD COLUMN returns text,
  ADD COLUMN exchange jsonb,
  ADD COLUMN unwaited boolean;
CREATE INDEX errands_returns ON factory.errands (returns) WHERE returns IS NOT NULL;
