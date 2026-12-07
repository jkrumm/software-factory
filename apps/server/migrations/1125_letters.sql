-- The daily letter (row tm-letter): one row per host-local day, the text as it was built that morning. The day is the key,
-- so a day sent twice is one row. `sent_at` is null until the owner's line took it.
CREATE TABLE factory.letters (
  day text PRIMARY KEY,
  text text NOT NULL,
  at timestamptz NOT NULL,
  sent_at timestamptz
);
