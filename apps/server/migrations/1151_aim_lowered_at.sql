-- The slot aim forgets the count it was lowered from after a quiet stretch with no new lowering (NL77): the time of the
-- last lowering is kept beside `depressed_from`.
ALTER TABLE factory.slot_aim
  ADD COLUMN lowered_at timestamptz;
