-- Issue 6218 (plan row pg-away-letter): the away letter goes through the page queue and belongs to no Issue, so a page's
-- issue may be null. The kind CHECK left with 1099; a letter is the kind `letter`, its key `page:letter:<date>`.
ALTER TABLE factory.checkpoint_pages ALTER COLUMN issue_id DROP NOT NULL;
