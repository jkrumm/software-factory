/**
 * A reply to a matter as data, so that one written without a connection is kept on the device and sent once when the
 * factory is reachable again. The same `perform` sends it at once while there is a connection.
 */

import type { ErrandReply } from '@software-factory/contract'
import { persisted } from 'basalt-ui'
import { z } from 'zod'
import {
  answerDecision,
  answerGate,
  ApiError,
  approveErrand,
  finishErrand,
  lookAndFinishErrand,
  putMatterLater,
  turnBackErrand,
} from './api.ts'

const ids = z.array(z.string())
const Act = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['decision', 'gate']),
    id: z.string(),
    answer: z.string(),
    note: z.string(),
    /** of a Decision: the tick "And from now on" */
    fromNowOn: z.boolean().optional(),
  }),
  z.object({ type: z.literal('finish'), ids, note: z.string(), outcome: z.enum(['done', 'answered']) }),
  z.object({ type: z.enum(['look', 'approve', 'turnBack']), ids, note: z.string() }),
  z.object({
    type: z.literal('later'),
    matterId: z.string(),
    note: z.string(),
    body: z.union([z.object({ until: z.string() }), z.object({ sign: z.literal('macbook') })]),
  }),
])
export type Act = z.infer<typeof Act>

/** `said` is what the toast says once the answer is stored. */
const Entry = z.object({
  matterId: z.string(),
  act: Act,
  said: z.string(),
  /** what stood in the field when it was sent: put back there if the factory does not take it */
  words: z.string(),
})
export type Entry = z.infer<typeof Entry>

export const outbox = persisted<Entry[]>('console-yours-outbox', { version: 1, initial: [], schema: z.array(Entry) })

/** The words he has written and not sent, by matter: they stay on the device. */
export const replyDrafts = persisted<Record<string, string>>('console-yours-drafts', {
  version: 1,
  initial: {},
  schema: z.record(z.string(), z.string()),
})

function keep(store: typeof replyDrafts, key: string, words: string): void {
  const { [key]: old, ...rest } = store.get()
  if (words === '' && old === undefined) return
  store.set(words === '' ? rest : { ...rest, [key]: words })
}

export const keepDraft = (matterId: string, words: string): void => keep(replyDrafts, matterId, words)

/**
 * His own words on a question's card, which keeps them only while it is mounted: by question, or by chat and message.
 * Its own store: the factory taking an answer drops them, not a kept answer or one given elsewhere.
 */
export const questionDrafts = persisted<Record<string, string>>('console-question-drafts', {
  version: 1,
  initial: {},
  schema: z.record(z.string(), z.string()),
})

export const keepQuestionDraft = (key: string, words: string): void => keep(questionDrafts, key, words)

export const chatQuestionKey = (thread: number, n: number): string => `chat-${thread}-${n}`

/** One kept answer per matter: a second one replaces the first. */
export function keepAnswer(entry: Omit<Entry, 'words'>): void {
  const words = replyDrafts.get()[entry.matterId] ?? ''
  outbox.set([...outbox.get().filter((old) => old.matterId !== entry.matterId), { ...entry, words }])
}

/**
 * Whether a failed call never reached the factory (no network, or a proxy in front of a restarting server): kept and tried
 * again. Any other status is the factory's answer, so one that keeps failing does not hold up those behind it.
 */
export const unreached = (error: unknown): boolean =>
  error instanceof TypeError || (error instanceof ApiError && [502, 503, 504].includes(error.status))

/** What one act came to beside being stored. */
export interface Performed {
  /** the Errand that stays open because its check disagrees; else null */
  open: ErrandReply | null
  /** the standing words the act left, each once */
  words: readonly string[]
}

const STORED: Performed = { open: null, words: [] }

/** Every Errand of the matter in turn; the first whose check disagrees ends the run with its reply. */
async function each(errands: readonly string[], send: (id: string) => Promise<ErrandReply>): Promise<Performed> {
  let settledElsewhere: unknown
  let sent = 0
  const words = new Set<string>()
  for (const id of errands) {
    try {
      const reply = await send(id)
      if (reply.errand.doneAt === null) return { open: reply, words: [...words] }
      if (reply.permission !== undefined) words.add(reply.permission)
      // a replay wrote nothing: it was closed before these words arrived, which the server says with a 200
      if (reply.result === 'replayed') settledElsewhere = new ApiError(409, `/v1/errands/${id}`)
      else sent += 1
    } catch (error) {
      // one already ended (a send that was cut short got this far) leaves the others to send
      if (!(error instanceof ApiError && error.status === 409)) throw error
      settledElsewhere = error
    }
  }
  if (sent === 0 && settledElsewhere) throw settledElsewhere
  return { open: null, words: [...words] }
}

/** Sends one act. */
export async function perform(act: Act): Promise<Performed> {
  switch (act.type) {
    case 'decision': {
      const { permission } = await answerDecision(act.id, act.answer, act.note, act.fromNowOn)
      keepQuestionDraft(act.id, '')
      return { open: null, words: permission === undefined ? [] : [permission] }
    }
    case 'gate':
      await answerGate(act.id, act.answer, act.note)
      return STORED
    case 'finish':
      return each(act.ids, (id) => finishErrand(id, act.note, act.outcome))
    case 'look':
      return each(act.ids, (id) => lookAndFinishErrand(id, act.note))
    case 'approve':
      for (const id of act.ids) await approveErrand(id, act.note)
      return STORED
    case 'turnBack':
      return each(act.ids, (id) => turnBackErrand(id, act.note || 'Do it yourself.', true))
    case 'later':
      await putMatterLater(act.matterId, act.body, act.note)
      return STORED
  }
}

export interface Sent {
  entry: Entry
  /** `stored`; `open`: its check still sees it; `refused`: the factory would not take it */
  outcome: 'stored' | 'open' | 'refused'
  error?: unknown
}

/**
 * Sends what is kept, oldest first, and stops at the first that does not reach the factory. The lock makes it once
 * across tabs; an entry leaves only with an answer, and a repeat of an answered one is the factory's 409.
 */
export function flush(): Promise<Sent[]> {
  return navigator.locks.request('console-yours-outbox', async () => {
    const results: Sent[] = []
    for (const entry of outbox.get()) {
      let result: Sent
      try {
        const { open } = await perform(entry.act)
        result = { entry, outcome: open === null ? 'stored' : 'open' }
      } catch (error) {
        if (unreached(error)) break
        result = { entry, outcome: 'refused', error }
      }
      // a newer answer to the same matter, written meanwhile, stays
      outbox.set(outbox.get().filter((old) => JSON.stringify(old) !== JSON.stringify(entry)))
      results.push(result)
    }
    return results
  })
}
