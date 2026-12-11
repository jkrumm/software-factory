-- Contract step of the endeavours view's words: the writer, its store and its agw call leave with this release, and
-- GET /v1/endeavours answers null words without reading a table. A rollback to the release before answers 500 on that
-- one route; no Console page reads it.
DROP TABLE factory.endeavour_words;
