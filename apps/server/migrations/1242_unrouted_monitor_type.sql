-- The type of a monitor with no route, so the alert filed for it later says whether it tries to reach something.
ALTER TABLE factory.intake_door_unrouted ADD COLUMN monitor_type text;
