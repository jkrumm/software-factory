/** The title of a chat that has no name yet: the first four words of its first message. Read-only SQL. */
import { THREAD_TITLE_CUT } from '@software-factory/contract'
import type { SQL } from 'bun'

/** `text` is the column of the message, as a fragment of `sql`; a word as long as a URL is still cut. */
export const unnamedTitle = (sql: SQL, text: unknown) => sql`left(array_to_string(
  (string_to_array(btrim(regexp_replace(${text}, '\\s+', ' ', 'g')), ' '))[1:4], ' '), ${THREAD_TITLE_CUT}::int)`
