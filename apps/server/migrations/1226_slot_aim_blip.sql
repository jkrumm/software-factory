-- The last lowering of the slot aim by a level 2 alone (NL98, domains/capacity/slot-aim.ts): the count before it, which
-- the aim goes back to after two quiet minutes, and whether it has. Null: none since the last memory trouble.
ALTER TABLE factory.slot_aim
  ADD COLUMN blip_from smallint CHECK (blip_from >= 1),
  ADD COLUMN blip_back boolean;
