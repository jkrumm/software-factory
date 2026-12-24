-- The one notice to the owner per outage of a monitor that is down with no route and no repo to place it in: the Errand
-- that tells him and the quarantined signal it stands for. Gone at the monitor's up or a route. Expand only: a new table.
CREATE TABLE factory.intake_monitor_notices (
  source     text NOT NULL,
  monitor    text NOT NULL,
  errand_id  text NOT NULL,
  signal_id  text NOT NULL,
  down_since timestamptz NOT NULL,
  PRIMARY KEY (source, monitor)
);
