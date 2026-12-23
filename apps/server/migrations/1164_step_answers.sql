-- A step already green on the same tree answers at once (`factory slot run`): a run says which command it was
-- (`command_key`: a hash of the arguments and the caller's environment), and each call answered by an earlier run is kept
-- to be counted.
ALTER TABLE factory.step_costs ADD COLUMN command_key text;
CREATE TABLE factory.step_answers (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at           timestamptz NOT NULL,
  -- the run that answered; kept as a number so the count outlives a trimmed ledger
  step_cost_id bigint      NOT NULL,
  name         text        NOT NULL,
  repo         text,
  cwd          text
);
CREATE INDEX step_answers_at ON factory.step_answers (at);
