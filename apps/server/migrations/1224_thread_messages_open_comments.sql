-- Issue 11604: the open messages include the kind comment, which the predicate of thread_messages_open (1203) lacks, so no
-- query of them could use it. Expand only: a later migration drops the old index.
CREATE INDEX thread_messages_unanswered ON factory.thread_messages (thread, n)
  WHERE answered_at IS NULL AND kind IN ('message', 'marks', 'comment');
