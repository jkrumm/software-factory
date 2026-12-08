-- When the admission last saw a queued Issue that the places count kept out (domains/capacity/places.ts): the hourly
-- judgment reads it over the whole hour. Expand only: null until the first such look.
ALTER TABLE factory.repo_places ADD COLUMN wanted_at timestamptz;
