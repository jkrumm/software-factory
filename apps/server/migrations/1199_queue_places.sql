-- Plan row ov-next-places: more (or fewer) places for a product until a time the owner names, and lending a place while
-- nobody else could start. An override ends by the clock; lending is off until he turns it on. Expand only.

CREATE TABLE factory.queue_places (
  project text PRIMARY KEY,
  places integer NOT NULL,
  until timestamptz NOT NULL,
  -- who set it: owner or orchestrator
  by text NOT NULL,
  why text,
  at timestamptz NOT NULL
);

-- project '' is every project's switch; a project's own row stands before it
CREATE TABLE factory.queue_lending (
  project text PRIMARY KEY,
  lending boolean NOT NULL,
  by text NOT NULL,
  why text,
  at timestamptz NOT NULL
);

-- a project's open stretch of lending: from its first lent place until it holds none
CREATE TABLE factory.queue_lend_stretches (
  project text PRIMARY KEY,
  since timestamptz NOT NULL
);

ALTER TABLE factory.capacity_claims ADD COLUMN lent boolean NOT NULL DEFAULT false;
