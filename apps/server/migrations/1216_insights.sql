-- Issue 11546 (plan row ov-worth-read): what the fixed rules find worth an act. One open row per rule and product; an ended
-- one stays, so "not useful" is remembered. Expand only.

CREATE TABLE factory.insights (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule text NOT NULL,
  product text NOT NULL,
  figure double precision NOT NULL,
  -- claim, unit, window, counted, could be wrong, act, next reading and what the factory did already
  body jsonb NOT NULL,
  found_at timestamptz NOT NULL,
  last_true_at timestamptz NOT NULL,
  ended_at timestamptz,
  ended_how text
);
CREATE UNIQUE INDEX insights_open ON factory.insights (rule, product) WHERE ended_at IS NULL;

-- when the oldest change a repo's users lack shipped: what "days behind production" counts from (`since` is the live change's)
ALTER TABLE factory.product_live ADD COLUMN waiting_since timestamptz;
