-- The team record: one append-only table of what the members, the planning sessions and the owner did and said to each
-- other. Every figure (a member's last line, its open referrals, who is paused, shifts and wakes per day) is a fold of
-- these rows in `domains/team/record.ts`; nothing derived is stored. `key` makes a write idempotent: the same key
-- twice is one row. `member` is a member's name or 'planner'; `kind` and `payload` are checked by the fold's schema, not here.
CREATE TABLE factory.team_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key text NOT NULL UNIQUE,
  member text NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL
);

CREATE INDEX team_events_by_at ON factory.team_events (at, id);
CREATE INDEX team_events_by_member ON factory.team_events (member, at DESC);
