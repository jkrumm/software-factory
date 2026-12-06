-- The plan gets tables: a plan is a folder with a rank and a status, a plan row is parsed text that code and the CLI read
-- without opening a file, and a gate is a wait outside the chain. Expand only: nothing reads or writes them yet but
-- the store port's own methods, and `planning_projects.plan` stays until its contract migration.

-- One plan of a project. Its status and rank are not columns: they change without a commit, so they are the fold of
-- `plan_events`.
CREATE TABLE factory.plans (
  -- `<project>/<plan>`
  id text PRIMARY KEY,
  project text NOT NULL,
  plan text NOT NULL,
  product text,
  appetite jsonb,
  decided jsonb,
  -- the git blob of the plan's file and the commit it was read at; a sync of an unchanged blob writes nothing
  blob text NOT NULL,
  commit text NOT NULL,
  synced_at timestamptz NOT NULL,
  UNIQUE (project, plan)
);

-- Append-only: what the owner or the factory did to a plan's place in the order.
CREATE TABLE factory.plan_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- no foreign key: the history outlives a plan whose folder is gone
  plan_id text NOT NULL,
  -- ranked, paused, resumed, shelved or closed; the word list is the store port's, as for `planning_edges.kind`
  kind text NOT NULL,
  -- the plan this one was ranked above; a `ranked` event only
  above text,
  actor text NOT NULL,
  reason text,
  at timestamptz NOT NULL
);

CREATE INDEX plan_events_by_plan ON factory.plan_events (plan_id, id);

-- One row file of a plan. A file that does not parse holds its own row alone: `parse_error` is set, `head` and `facts` stay empty.
CREATE TABLE factory.plan_rows (
  project text NOT NULL,
  key text NOT NULL,
  plan text NOT NULL,
  path text NOT NULL,
  open boolean NOT NULL,
  blob text NOT NULL,
  commit text NOT NULL,
  head jsonb,
  facts jsonb,
  paths text[] NOT NULL DEFAULT '{}',
  parse_error text,
  synced_at timestamptz NOT NULL,
  PRIMARY KEY (project, key)
);

CREATE INDEX plan_rows_by_plan ON factory.plan_rows (project, plan);
CREATE INDEX plan_rows_by_path ON factory.plan_rows USING gin (paths);

-- A wait of an Issue that is not another Issue: a date, a release, the owner's answer, a pull request. `default_answer` and
-- `due` say what happens when nobody answers by then.
CREATE TABLE factory.planning_gates (
  issue_id text NOT NULL REFERENCES factory.issues (id),
  -- date, release, owner or pr
  kind text NOT NULL,
  ref text NOT NULL,
  default_answer text,
  due timestamptz,
  source text NOT NULL,
  created_at timestamptz NOT NULL,
  checked_at timestamptz,
  passed_at timestamptz,
  defaulted_at timestamptz,
  PRIMARY KEY (issue_id, kind, ref)
);

-- The plan an Issue or a filed row came from, as `plans.id`. The Issue's is the fold of its `filed` event.
ALTER TABLE factory.planning_filed_rows ADD COLUMN plan text;
ALTER TABLE factory.issues ADD COLUMN plan text;
