-- The two aims of the capacity loop are coupled (NL69): the slot aim keeps the count it was lowered from until it is back
-- there, and the lead aim keeps the count memory trouble lowered it from for as long.
ALTER TABLE factory.slot_aim
  ADD COLUMN depressed_from smallint CHECK (depressed_from >= 1),
  ADD COLUMN lead_return_to smallint CHECK (lead_return_to >= 1);
