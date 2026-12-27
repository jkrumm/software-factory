-- Issue 12114 (plan row tk-new-product): the name a chat was begun with that no product has yet. Such a chat has no home
-- product; a move clears it. Expand only (rollback: DROP the column).

ALTER TABLE factory.threads ADD COLUMN new_product text;
