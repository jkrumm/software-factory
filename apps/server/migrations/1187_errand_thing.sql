-- The one thing an Errand is about, as `<kind>:<id>` (`--thing`, or the alert of its Issue): what may be joined is in
-- `domains/errands/match.ts`. Errands raised without carry none.
ALTER TABLE factory.errands ADD COLUMN thing text;

CREATE INDEX errands_open_thing ON factory.errands (thing) WHERE done_at IS NULL AND thing IS NOT NULL;
