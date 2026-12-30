import { persisted } from 'basalt-ui'
import { z } from 'zod'

/** What a head said last, and when: what it says greyed while the next read is on its way. */
export interface LastAnswer {
  sentence: string
  /** epoch ms of the read it was made from */
  at: number
}

/** The device keeps this many heads; the oldest go. */
const HEADS = 60

const store = persisted('console:last-answers', {
  version: 1,
  initial: {},
  schema: z.record(z.string(), z.object({ sentence: z.string(), at: z.number() })),
})

export const lastAnswer = (head: string): LastAnswer | undefined => store.get()[head]

export function keepAnswer(head: string, answer: LastAnswer): void {
  store.set((was) => {
    const rest = Object.entries(was)
      .filter(([key]) => key !== head)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, HEADS - 1)
    return Object.fromEntries([[head, answer], ...rest])
  })
}
