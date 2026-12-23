-- The runs on a step host that ended before their step started, since it last started one: what a host's hold is read from.
-- A run that starts its command deletes its host's rows.
CREATE TABLE factory.step_host_start_faults (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  host text NOT NULL,
  at timestamptz NOT NULL,
  project text NOT NULL,
  error text NOT NULL
);
