import * as z from 'zod'
import { isStorable } from './storable.ts'

/** One answer of a question: the words a tap sends, and what they mean. */
export const ThreadOption = z
  .strictObject({
    answer: z.string().trim().min(1).max(200).refine(isStorable, 'holds a NUL or a lone surrogate'),
    means: z.string().trim().min(1).max(300).refine(isStorable, 'holds a NUL or a lone surrogate'),
  })
  .meta({ id: 'ThreadOption' })
export type ThreadOption = z.infer<typeof ThreadOption>

/** The chat's own question that waits for him, however far back it was asked: what "Asks you" and Yours read. */
export const ThreadAsked = z
  .strictObject({
    /** the message that asks */
    n: z.number().int(),
    text: z.string(),
    /** the answers it gives to tap; none: he answers in words */
    options: z.array(ThreadOption),
    storedAt: z.string(),
  })
  .meta({ id: 'ThreadAsked' })
export type ThreadAsked = z.infer<typeof ThreadAsked>
