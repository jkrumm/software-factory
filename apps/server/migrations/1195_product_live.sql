-- What each repo's users have, as the product-live loop last found it: one row per repo, overwritten each pass.
CREATE TABLE factory.product_live (
  repo text PRIMARY KEY,
  ref text,
  commit text,
  issue_id text REFERENCES factory.issues (id),
  since timestamptz,
  behind integer,
  bumps integer,
  checked_at timestamptz NOT NULL,
  problem text
);
