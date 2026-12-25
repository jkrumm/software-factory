-- Issue 11452 (plan row sg-paused): a product the owner paused starts nothing but security fixes. The switch stays a
-- drain with no end, so an older release still holds the project; `paused` counts only while the state is drain and no
-- end is given. `security` marks the finding of dependency updates that names an advisory. Expand only.

ALTER TABLE factory.capacity_queue_states ADD COLUMN paused boolean NOT NULL DEFAULT false;
ALTER TABLE factory.loop_findings ADD COLUMN security boolean NOT NULL DEFAULT false;
