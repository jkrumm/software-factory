-- The first rows of `factory.way_time` counted a rerun on uncommitted files as the same red and missed a red its agent waited
-- on. They are derived: the host loop writes every one of the last 14 days again.
DELETE FROM factory.way_time;
