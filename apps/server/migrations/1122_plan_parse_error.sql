-- A `plan.md` that does not parse marks its own plan, as a broken row file marks its own row: the last good frontmatter
-- stays, `blob` is the broken file's, and `parse_error` says why; such a file is read again at each sync. Expand only.
ALTER TABLE factory.plans ADD COLUMN parse_error text;
