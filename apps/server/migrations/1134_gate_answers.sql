-- An owner gate keeps what its row offered him: each answer and what it does, in the row's order. Null for a gate filed
-- without them. Expand only.
ALTER TABLE factory.planning_gates ADD COLUMN answers jsonb;
