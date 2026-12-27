import { persisted } from 'basalt-ui'
import * as z from 'zod'

/** What the last new chat was for: the guess when nothing else says. */
export const lastFor = persisted('talk:for', { version: 1, initial: [] as string[], schema: z.array(z.string()) })

/** What a chat is for, as the server takes it: one product is its home, several have none. */
export const forBody = (chosen: readonly string[]) => ({
  product: chosen.length === 1 ? (chosen[0] ?? null) : null,
  products: chosen.length === 1 ? [] : [...chosen],
})
