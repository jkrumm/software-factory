-- Away credit cap (row pg-away-credit-cap): `credit_baseline_usd` is the metered key's rolling 30-day spend at the moment a set
-- with a cap stored it; the cap holds while the rise over it stays below `credit_cap_usd`. Null with no cap. Expand only:
-- no existing row changes.
ALTER TABLE factory.away ADD COLUMN credit_baseline_usd double precision;
