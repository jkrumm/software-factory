-- Who gave a chat its own title; null: none, the factory's words, or unknown. Expand only (rollback: DROP the column).
ALTER TABLE factory.threads ADD COLUMN title_by text CHECK (title_by IN ('agent', 'owner'));

-- The titles of the open chats on 30 December, each verified in the request traces: a lead opened the `carry-*` chats
-- with their titles, and their own agents named the numbered ones. Any other title may be the factory's words (a
-- page's subject under a UUID made_id looks the same in this table), so it stays unknown.
UPDATE factory.threads SET title_by = 'agent'
WHERE title IS NOT NULL AND NOT standing AND ended_at IS NULL
  AND (made_id LIKE 'carry-%' OR thread IN (110, 122, 123, 124, 126, 127, 128, 129, 130));
