import * as z from 'zod'
import type { PostPort } from '../../domains/threads/outbox.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { CALL_TIMEOUT_MS, irisCalls, type IrisLine } from './iris.ts'

const Memo = z.object({
  device: z.string(),
  transcript: z.string().nullable(),
  createdAt: z.string(),
  from: z.string().optional(),
  kind: z.string().optional(),
  threadId: z.string().optional(),
})
/** Iris's own 404: one without it is a door that does not lead to Iris, not an answer. */
const NotFound = z.object({ error: z.literal('not_found') })
const Posted = z.object({ conversationId: z.string() })

/** The statuses that say a post is wrong as it is; every other failure passes, so the post is kept. */
const POST_REFUSED = [400, 413, 422]

/** The way back of the chats: a memo by its id, and a post into a conversation (`POST /v1/posts`, idempotent by its key). */
export function irisPostPort(line: IrisLine, timeoutMs = CALL_TIMEOUT_MS): PostPort {
  const { call, failure } = irisCalls(line, timeoutMs)
  return {
    async memo(id) {
      const sent = await call('GET', `/memos/${encodeURIComponent(id)}`)
      if (!sent.ok) return sent
      const { status, json } = sent.value
      if (status === 404)
        return NotFound.safeParse(json).success
          ? ok(null)
          : err(portError('unreadable', 'iris answered a memo with a 404 that is not its own'))
      if (status !== 200) return err(failure(status, json))
      const memo = Memo.safeParse(json)
      return memo.success ? ok(memo.data) : err(portError('unreadable', 'iris answered a memo in no known shape'))
    },

    async post(body) {
      const sent = await call('POST', '/posts', { body })
      if (!sent.ok) return sent
      const { status, json } = sent.value
      // the key holds a post already: it arrived
      if (status === 409) return ok({ conversationId: null })
      if (status !== 200 && status !== 201) {
        const { detail } = failure(status, json)
        return err(portError(POST_REFUSED.includes(status) ? 'refused' : 'gone', detail))
      }
      const posted = Posted.safeParse(json)
      return posted.success
        ? ok({ conversationId: posted.data.conversationId })
        : err(portError('unreadable', 'iris answered a post with no conversation'))
    },
  }
}
