-- The newest revision's text of each artifact, for `factory artifact search`. Filled by the checkpoints pass, never by the
-- write that stores a revision: Postgres refuses a tsvector over 1 MB, which must never refuse a document. `failed` says why
-- a text could not be read or indexed (its body is then empty, so the pass does not try it again until the next revision).
-- The configuration is `simple`: the documents are English and German. Expand only (rollback: DROP TABLE).

CREATE TABLE factory.artifact_texts (
  artifact_id text    PRIMARY KEY REFERENCES factory.artifacts (id),
  revision    integer NOT NULL,
  title       text    NOT NULL,
  body        text    NOT NULL,
  failed      text,
  tsv         tsvector NOT NULL
);

CREATE INDEX artifact_texts_tsv ON factory.artifact_texts USING gin (tsv);
