-- The Basalt Maintainer's drift job (row tm-basalt-drift): one row per daily run that found a changed hash, with the parts the
-- hash covers and what moved since the run before. An unchanged day writes nothing. The newest row is the last hash.
CREATE TABLE factory.basalt_drift (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  hash text NOT NULL,
  parts jsonb NOT NULL,
  diff jsonb NOT NULL
);

CREATE INDEX basalt_drift_by_at ON factory.basalt_drift (at DESC, id DESC);
