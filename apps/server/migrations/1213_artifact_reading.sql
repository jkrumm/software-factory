-- What the library lists of a document without reading its file (`factory read library`): the first paragraph after the
-- title, the number of words, and the steps its plan had when the newest revision was written (null where not known).
-- Filled by the text pass, which reads every row without a sentence once more. Expand only: the previous release ignores
-- the columns (rollback: DROP COLUMN all three).

ALTER TABLE factory.artifact_texts ADD COLUMN sentence text;
ALTER TABLE factory.artifact_texts ADD COLUMN words integer;
ALTER TABLE factory.artifact_texts ADD COLUMN plan_steps integer;
