-- One row per grant of a test slot: which step held a slot from when to when. `capacity_slots` keeps only the live rows and
-- `step_costs` is the caller's own best-effort report, so neither can say afterwards who held a slot while the load rose.
-- The capacity store writes it with every change of the slots: a holder is upserted, a holder that is gone gets
-- `released_at`, never later than the end of its lease (equal to it: the holder stopped renewing). Null with a lease in the
-- past: it lapsed and no call has rewritten the slots since.
CREATE TABLE factory.slot_holds (
  slot_id      text        NOT NULL,
  granted_at   timestamptz NOT NULL,
  name         text        NOT NULL,
  cwd          text,
  host         text,
  leased_until timestamptz NOT NULL,
  released_at  timestamptz,
  PRIMARY KEY (slot_id, granted_at)
);
CREATE INDEX slot_holds_leased_until ON factory.slot_holds (leased_until);
CREATE INDEX slot_holds_open ON factory.slot_holds (slot_id) WHERE released_at IS NULL;
