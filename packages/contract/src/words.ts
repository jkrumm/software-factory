import * as z from 'zod'

/** The response header of a write of Hermes that named a memo: whose word it carries, or why none. */
export const WORD_HEADER = 'x-factory-word'

export const WORD_LIST_LIMIT = 30

export const WordListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() })

export const HermesWriteView = z
  .object({
    at: z.string(),
    route: z.string(),
    target: z.string(),
    /** null: no word of his */
    word: z
      .object({ memo: z.string(), sentences: z.string(), text: z.string(), conversation: z.string().nullable() })
      .nullable(),
  })
  .meta({ id: 'HermesWriteView' })

export const WordList = z.object({ writes: z.array(HermesWriteView) }).meta({ id: 'WordList' })
export type WordList = z.infer<typeof WordList>

export const WordMemoView = z
  .object({
    memo: z.string(),
    at: z.string(),
    device: z.string(),
    /** why it is not his word now; null: it counts */
    notCounted: z.string().nullable(),
    sentences: z.array(
      z.object({ n: z.number().int(), text: z.string(), quoted: z.boolean(), correction: z.boolean() }),
    ),
  })
  .meta({ id: 'WordMemoView' })
export type WordMemoView = z.infer<typeof WordMemoView>
