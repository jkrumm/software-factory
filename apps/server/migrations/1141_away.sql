-- Away: the owner's one record of being away (row pg-away-switch). `factory.away` holds the record, one row at most (the
-- key is the constant true); `factory.away_log` is its history, append-only: a set writes the record as set, an end writes
-- it as ended. Whether it is scheduled, active or ended is derived from `from_at`, `until_at` and `ended_at`, never stored.
-- `credit_cap_usd` and `signed` stay null and empty until the rows that read them land. Expand only: no existing row changes.
CREATE TABLE factory.away (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  from_at timestamptz NOT NULL,
  until_at timestamptz NOT NULL CHECK (until_at > from_at),
  reach text NOT NULL,
  work_repos text NOT NULL,
  frozen jsonb NOT NULL DEFAULT '[]'::jsonb,
  credit_cap_usd double precision,
  signed jsonb NOT NULL DEFAULT '[]'::jsonb,
  letter_tz text NOT NULL,
  set_by text NOT NULL,
  set_at timestamptz NOT NULL,
  reason text,
  ended_at timestamptz,
  ended_by text
);

CREATE TABLE factory.away_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  kind text NOT NULL,
  by text NOT NULL,
  record jsonb NOT NULL
);

CREATE INDEX away_log_by_at ON factory.away_log (at DESC, id DESC);

CREATE FUNCTION factory.away_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'factory.away_log is append-only';
END
$$;

CREATE TRIGGER away_log_append_only BEFORE UPDATE OR DELETE ON factory.away_log
  FOR EACH ROW EXECUTE FUNCTION factory.away_log_append_only();
