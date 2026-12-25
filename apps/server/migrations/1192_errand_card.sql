-- What the owner reads before he stands up: minutes, why him, what if he leaves it, steps and done when, each with who
-- wrote it (`from`: raiser or screen). `card_asked_at` is when the screen answered for it, `card_tries` the calls that did not.
ALTER TABLE factory.errands
  ADD COLUMN card jsonb,
  ADD COLUMN card_asked_at timestamptz,
  ADD COLUMN card_tries integer NOT NULL DEFAULT 0;
