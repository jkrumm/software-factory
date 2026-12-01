-- Step hosts are a list (issue 4022): every figure kept per host is keyed on its name. Rows written before this are the one
-- host there was, `vps`.

-- Expand only, so the release before this one still runs on it: `remote_samples` keeps its key on `at` (that release
-- inserts `ON CONFLICT (at)`), and two hosts read at the same millisecond keep one of the two samples.
-- production's pressure is a baseline per host
ALTER TABLE factory.remote_samples ADD COLUMN host text NOT NULL DEFAULT 'vps';

-- which host a run on the mini disagreed with: a bench keeps a step off that host only (null: `vps`)
ALTER TABLE factory.step_costs ADD COLUMN disagreed_with text;

-- the bench reads a step's green runs on a host
CREATE INDEX step_costs_away_green ON factory.step_costs (name, host, at DESC) WHERE host IS NOT NULL AND exit_code = 0;
