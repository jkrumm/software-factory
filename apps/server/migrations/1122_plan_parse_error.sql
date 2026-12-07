-- A `plan.md` that does not parse marks its own plan, as a broken row file marks its own row: the last good frontmatter
-- stays, `blob` is the broken file's, so it is not read again, and `parse_error` says why. Expand only.
ALTER TABLE factory.plans ADD COLUMN parse_error text;
