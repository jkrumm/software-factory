-- The hosts the owner drained (`factory host drain`): no new lead and no new step there until `factory host return`
-- deletes the row. `interrupt_at`: from then a lead's turn still running is interrupted (`--wait`); NULL: never.
CREATE TABLE factory.host_drains (
  host text PRIMARY KEY,
  reason text NOT NULL,
  drained_at timestamptz NOT NULL,
  interrupt_at timestamptz
);
