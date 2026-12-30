-- What `factory lead check-room` found on a lead host, per kit: a host whose newest kit is red or has no row takes no new
-- lead (`domains/capacity/placement.ts`), and a red one is a health line.
CREATE TABLE factory.lead_checks (
  host text NOT NULL,
  -- the kit's commit and the image tag the check ran in; empty where the start failed before they were read
  kit text NOT NULL,
  image text NOT NULL,
  ok boolean NOT NULL,
  -- the first red probe in one line
  failed text,
  probes jsonb NOT NULL,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (host, kit)
);
