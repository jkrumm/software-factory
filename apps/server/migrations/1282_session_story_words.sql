-- Issue 13410 (plan row dn-ended-days): the Ended page finds an ended agent by a word it said. Same words as Find
-- (`factory.find_words`, 1234), over the sentences of a lead's session alone. Expand only (rollback: DROP INDEX).

CREATE INDEX session_story_words ON factory.session_story USING gin (factory.find_words(text))
  WHERE kind = 'sentence' AND issue_id IS NOT NULL;
