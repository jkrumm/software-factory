-- An owner gate is answered by id (`gate_<id>`), and keeps who answered it, when and with what note. Expand only: the
-- identity column numbers the stored gates as it is added.
ALTER TABLE factory.planning_gates
  ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN answered_at timestamptz,
  ADD COLUMN answered_by text,
  ADD COLUMN note text;

CREATE UNIQUE INDEX planning_gates_by_id ON factory.planning_gates (id);
