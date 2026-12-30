-- Issue 13398 (plan row hi-word): one row per write of Hermes, with the owner's sentences behind it or none. A record,
-- never a gate. Expand only (rollback: DROP the table; the release before does not read it).
CREATE TABLE factory.hermes_writes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  route text NOT NULL,
  target text NOT NULL,
  -- NULL in all four: no word of his
  memo text,
  sentences text,
  words text,
  conversation text
);
