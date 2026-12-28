-- What each send of a call carried that its answer is read against, oldest first: a call taken up again after a restart is sent
-- with a rebuilt input, and the answer it joins is about an earlier one. The throughput review keeps its figures here.
-- Expand only.
ALTER TABLE factory.loop_calls ADD COLUMN sent jsonb NOT NULL DEFAULT '[]';
