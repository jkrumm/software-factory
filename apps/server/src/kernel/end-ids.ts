/** The start of the ids of the messages that close a chat: the server's own. The ask and its answer raise no dot;
 * the lines of a chat that ended by itself raise one until he has opened it (`read/chats.ts`). */
export const END_IDS = 'end:'

/** The `end_why` of a chat he ended himself; a read tells it from one that ended by itself. */
export const ENDED_BY_HIM = 'Closed by you'
