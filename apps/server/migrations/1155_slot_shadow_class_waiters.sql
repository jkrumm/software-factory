-- The callers held back by an exclusive step group (an Apple step while another holds a slot) at each slot minute. They
-- wait for the group, not for a slot, so a base slot empty beside only such waiters is the rule working: the self-watch's
-- base_empty rule leaves them out, as the lead admission's test line does (`testLineOf`).
ALTER TABLE factory.slot_shadow ADD COLUMN class_waiters integer NOT NULL DEFAULT 0;
