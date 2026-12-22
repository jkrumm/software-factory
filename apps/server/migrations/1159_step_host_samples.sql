-- What each step host offered, minute by minute (`read machine-use`): `step_host_state` keeps only the last answer, so the
-- hours a host offered slots, was away or did not answer are not to be had afterwards. Pruned with the host samples.
CREATE TABLE factory.step_host_samples (
  host     text        NOT NULL,
  at       timestamptz NOT NULL,
  answered boolean     NOT NULL,
  offering boolean     NOT NULL,
  -- how many steps it runs at once; NULL: it has no fixed count (it takes what fits), or it did not answer
  offered  integer,
  PRIMARY KEY (host, at)
);
