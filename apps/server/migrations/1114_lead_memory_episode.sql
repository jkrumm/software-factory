-- The lead aim's memory episode (NL70): the leads running when memory trouble began and its last minute of trouble. The
-- aim stays under that count until memory has been quiet for the stretch the code names.
ALTER TABLE factory.slot_aim
  ADD COLUMN lead_episode_began smallint CHECK (lead_episode_began >= 0),
  ADD COLUMN lead_episode_last  timestamptz;
