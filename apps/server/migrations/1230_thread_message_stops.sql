-- Stop above the box (tk-chat-stop): when the owner stopped the agent on a message, and when he opened it again. A message is
-- stopped while it has a `stopped_at` and no `gone_on_at`; both stay, so a later take can say that he stopped it.
ALTER TABLE factory.thread_messages ADD COLUMN stopped_at timestamptz;
ALTER TABLE factory.thread_messages ADD COLUMN gone_on_at timestamptz;
