-- Plan row dk-back-later: a matter of Yours the owner put off, one row per item id. It rests until `until`, or until the
-- sign (the MacBook in use). The latest set holds; `--now` or the sign ends it, a time ends by itself. Expand only: an
-- older release reads none of it and lists the matter as before.

CREATE TABLE factory.matters_later (
  matter_id text PRIMARY KEY,
  until timestamptz,
  sign text,
  words text,
  -- who said it: owner or orchestrator
  by text NOT NULL,
  at timestamptz NOT NULL,
  ended_at timestamptz,
  -- 'now' or 'sign'; null while open or when the time passed
  ended_how text,
  CHECK ((until IS NULL) <> (sign IS NULL))
);
