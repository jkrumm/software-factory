-- The places count of a project that lands by pull request (domains/capacity/places.ts): how many of its leads may work at
-- once, following its merge window. `checked_at` is the last hourly judgment, `stepped_at` and `reason` the last step.
-- Expand only: a project with no row is at the start count.
CREATE TABLE factory.repo_places (
  project    text        PRIMARY KEY,
  places     smallint    NOT NULL CHECK (places >= 1),
  checked_at timestamptz NOT NULL,
  stepped_at timestamptz NOT NULL,
  reason     text        NOT NULL
);
