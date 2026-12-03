-- The words of the endeavours view: one paragraph per endeavour (`collection:<id>`, `plan:<project>`) and one for the night
-- (`night`), written by a cheap model from that thing's figures. `figures_sha` is the hash of the figures the words were
-- written from: the same figures are never written again, and a changed one only after an hour. Expand only.

CREATE TABLE factory.endeavour_words (
  id          text        PRIMARY KEY,
  figures_sha text        NOT NULL,
  words       text        NOT NULL,
  written_at  timestamptz NOT NULL
);
