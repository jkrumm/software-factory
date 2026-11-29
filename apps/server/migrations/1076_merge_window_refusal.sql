-- What refused a merge window: the step, the head it was for and whether that head had green CI when it entered.
-- Expand only; a report without them stores nulls.

ALTER TABLE factory.merge_windows
  ADD COLUMN step text,
  ADD COLUMN head text,
  ADD COLUMN allow_red boolean,
  ADD COLUMN no_ci boolean,
  ADD COLUMN entered_green boolean;
