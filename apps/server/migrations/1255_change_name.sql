-- The short name of a change (`short` on every read): what its filer or `issue name` gave, the fold of the `filed` and
-- `named` events. Null: a read makes one from the title. A signal keeps the name for the Issue it may become.
ALTER TABLE factory.issues ADD COLUMN name text;
ALTER TABLE factory.intake_signals ADD COLUMN name text;
