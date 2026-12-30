-- Who gave a chat its own title; null: none, the factory's words, or unknown. Expand only (rollback: DROP the column).
ALTER TABLE factory.threads ADD COLUMN title_by text CHECK (title_by IN ('agent', 'owner'));

-- The titles the open chats have today. Request traces show that no one but a chat's own agent ever named one, and that
-- the chats made as `carry-*` were opened with their titles by a lead. Every other made_id holds the factory's words.
UPDATE factory.threads SET title_by = 'agent'
WHERE title IS NOT NULL AND NOT standing AND ended_at IS NULL
  AND (made_id LIKE 'carry-%' OR made_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
