-- `GET /v1/find` matches a change by its title or result, and a document by his comment, with a word's start. Expand only:
-- indexes on tables that exist (rollback: DROP INDEX the three).
CREATE INDEX issues_title_words ON factory.issues USING gin (factory.find_words(title));
CREATE INDEX issue_events_result_words ON factory.issue_events USING gin (factory.find_words(payload->>'result'))
  WHERE kind = 'shipped';
CREATE INDEX annotations_comment_words ON factory.annotations USING gin (factory.find_words(comment))
  WHERE author IS DISTINCT FROM 'lead';
