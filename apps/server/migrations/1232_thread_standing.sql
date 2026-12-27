-- Issue 12058 (plan row tk-talk-just): the one chat that is only for talking. The server makes it, it has no product and
-- never ends; at most one exists.

ALTER TABLE factory.threads ADD COLUMN standing boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX threads_standing ON factory.threads (standing) WHERE standing;
