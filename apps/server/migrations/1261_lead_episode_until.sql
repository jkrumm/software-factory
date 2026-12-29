-- When the lead aim's memory episode holds until (NL102): 30 minutes past trouble that goes on, 10 past a single jump or a
-- blip. Before this column the hold was `lead_episode_last` plus 30 minutes, which is what the rows already stored say.
ALTER TABLE factory.slot_aim
  ADD COLUMN lead_episode_until timestamptz;
UPDATE factory.slot_aim SET lead_episode_until = lead_episode_last + interval '30 minutes' WHERE lead_episode_last IS NOT NULL;
