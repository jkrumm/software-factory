-- Who returned an Errand (`factory errand return`), on the new row only: `exchange` keeps six lines, so the return's own
-- line can be trimmed away. Null for a row no return made and for one returned before this column.
ALTER TABLE factory.errands ADD COLUMN returned_by text;
