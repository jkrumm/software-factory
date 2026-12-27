-- tk-chat-find: Find reaches a chat by its words. Expand only (rollback: DROP the indexes, then the function).

-- The one reading of a chat's words, of the text stored and of the words asked for. Configuration `simple`: English and
-- German, no stemming. The punctuation of paths and names splits, so `thread-store.ts` is found by `store` and by `ts`, and a number after a
-- hyphen is not read as a negative one.
CREATE FUNCTION factory.find_words(text) RETURNS tsvector LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN to_tsvector('simple'::regconfig, translate($1, './\_:@-', '       '));

CREATE INDEX thread_messages_words ON factory.thread_messages USING gin (factory.find_words(text));
CREATE INDEX thread_notes_words ON factory.thread_notes USING gin (factory.find_words(text));
CREATE INDEX threads_title_words ON factory.threads USING gin (factory.find_words(title));
