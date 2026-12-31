-- Issue 13667 (plan row hi-news-risk): the news of a chat marked as a risk, the one kind of news that is posted to Iris.
-- Expand only (rollback: DROP the column; the release before does not read it).
ALTER TABLE factory.thread_messages ADD COLUMN tell text CHECK (tell = 'risk');
