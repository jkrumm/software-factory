import { LIMIT_KINDS } from '@software-factory/contract'
import * as z from 'zod'

const Places = z.object({ places: z.number().int(), ruled: z.boolean() }).nullable()

export const Figures = z.object({
  proof: z.array(z.object({ words: z.string(), value: z.number(), unit: z.string().nullable() })),
  places: Places,
  second: z.object({ project: z.string().nullable(), places: Places }).nullable(),
})

/** A row of `factory.limit_now`. */
export const StretchRow = z.object({
  kind: z.enum(LIMIT_KINDS),
  project: z.string().nullable(),
  since: z.date(),
  figures: Figures,
  second_kind: z.enum(LIMIT_KINDS).nullable(),
  seen_at: z.date(),
  candidate_kind: z.enum(LIMIT_KINDS).nullable(),
  candidate_project: z.string().nullable(),
  candidate_at: z.date().nullable(),
})
