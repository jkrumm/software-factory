-- When an Errand's check first exited 0. Only a check that once said the step is missing may close its Errand.
ALTER TABLE factory.errands ADD COLUMN check_needed_at timestamptz;
