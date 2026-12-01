-- Expand: a host minute's memory and swap are stored as amounts (1044_host_bytes.sql); the share of the RAM is derived
-- from them, percent with one decimal, so the code no longer reads or writes `memory_used_pct` and `swap_used_pct`.
-- Null where the minute read no amount or no RAM. Both columns are nullable, so the code before this one still starts.
-- A later migration drops them.
CREATE FUNCTION factory.share_pct(amount_bytes bigint, ram_bytes bigint) RETURNS double precision
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN (round(amount_bytes * 1000.0 / nullif(ram_bytes, 0)) / 10)::double precision;
