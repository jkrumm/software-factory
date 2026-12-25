import * as z from 'zod'
import { ISSUE_ID_META } from './issues.ts'
import { IssueRef } from './planning.ts'
import { isStorable } from './storable.ts'

/** Puts an Issue before every plan rank (`queue next`). */
export const QueueNextBody = z
  .strictObject({
    issue: z.string().min(1).max(64).meta(ISSUE_ID_META),
    /** why it goes first, in one sentence */
    why: z.string().trim().min(1).max(500).refine(isStorable, 'holds a NUL or a lone surrogate'),
  })
  .meta({ id: 'QueueNextBody' })
export type QueueNextBody = z.infer<typeof QueueNextBody>

export const QueueNextEntry = z.object({
  issue: IssueRef,
  /** when it was put first: the oldest entry starts first */
  at: z.string(),
  by: z.string(),
  why: z.string(),
  /** true when the factory put it there itself */
  auto: z.boolean(),
})
export type QueueNextEntry = z.infer<typeof QueueNextEntry>

/** The open entries, oldest first. */
export const QueueNextList = z.object({ entries: z.array(QueueNextEntry) }).meta({ id: 'QueueNextList' })
export type QueueNextList = z.infer<typeof QueueNextList>

export const QueueNextReply = z
  .object({
    /** the Issue's open entry; null after an undo */
    entry: QueueNextEntry.nullable(),
    /** false: nothing changed */
    stored: z.boolean(),
    /** set when the answer holds despite a flaw */
    notice: z.string().nullable(),
  })
  .meta({ id: 'QueueNextReply' })
export type QueueNextReply = z.infer<typeof QueueNextReply>
