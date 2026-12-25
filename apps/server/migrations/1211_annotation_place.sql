-- Where a comment stands in a later revision (Issue 11529): the passage the answer pointed at or a rule found, and the
-- revision it was found in. `now_revision` without `now_place` says it was looked for and not found, so the pass that
-- places old comments looks once. Both nullable: a release before this one writes neither.
ALTER TABLE factory.annotations
  ADD COLUMN now_place jsonb,
  ADD COLUMN now_revision integer;
