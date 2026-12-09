-- Contract: no code reads or writes `made_by` since release #998 (2 December).
ALTER TABLE factory.intake_signals DROP COLUMN made_by;
