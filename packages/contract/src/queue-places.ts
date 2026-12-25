import * as z from 'zod'
import { MAX_LEADS } from './project-file.ts'
import { isStorable } from './storable.ts'

const why = z.string().trim().max(500).refine(isStorable, 'holds a NUL or a lone surrogate').nullable().default(null)

/** A product's places until a time (`queue places`). */
export const QueuePlacesBody = z
  .strictObject({
    places: z.number().int().min(1).max(MAX_LEADS),
    /** ISO time, at most 14 days ahead; needed: the server refuses without it and names the command */
    until: z.string().max(64).nullable().default(null),
    why,
  })
  .meta({ id: 'QueuePlacesBody' })
export type QueuePlacesBody = z.infer<typeof QueuePlacesBody>

export const QueuePlacesReply = z
  .object({
    project: z.string(),
    override: z
      .object({
        places: z.number().int(),
        until: z.string(),
        by: z.string(),
        why: z.string().nullable(),
        at: z.string(),
      })
      .nullable(),
    /** false: nothing changed */
    stored: z.boolean(),
    /** set when the answer holds despite a flaw */
    notice: z.string().nullable(),
  })
  .meta({ id: 'QueuePlacesReply' })
export type QueuePlacesReply = z.infer<typeof QueuePlacesReply>

/** Lending a place while nobody else could start (`queue lend`). */
export const QueueLendBody = z
  .strictObject({ on: z.boolean(), project: z.string().min(1).max(200).nullable().default(null), why })
  .meta({ id: 'QueueLendBody' })
export type QueueLendBody = z.infer<typeof QueueLendBody>

export const QueueLendReply = z
  .object({
    on: z.boolean(),
    /** null: every project's switch */
    project: z.string().nullable(),
    by: z.string(),
    why: z.string().nullable(),
    at: z.string(),
  })
  .meta({ id: 'QueueLendReply' })
export type QueueLendReply = z.infer<typeof QueueLendReply>
