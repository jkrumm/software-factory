-- One quiet window of the dev host (`factory queue quiet`): a time in which only one project's one lead runs.
CREATE TABLE factory.quiet_window (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  project text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  set_at timestamptz NOT NULL,
  set_by text NOT NULL,
  reason text
);
