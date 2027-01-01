import * as z from 'zod'
import { ISSUE_ID_META } from './issues.ts'
import { isStorable } from './storable.ts'

/** The words a change to the machine reads in, whoever made it. */
export const CHANGE_WORDS = ['worked', 'no effect', 'worse', 'taken back', 'waiting', 'never measured'] as const
export type ChangeWord = (typeof CHANGE_WORDS)[number]

/** The same words as `change judge --verdict` takes them: a flag value holds no space. */
export const CHANGE_VERDICTS = ['worked', 'no-effect', 'worse', 'taken-back', 'waiting', 'never-measured'] as const
export type ChangeVerdict = (typeof CHANGE_VERDICTS)[number]

/** `order`: an entry of `queue next`, which has no figure and is never `never measured`; `tuning`: every other act. */
export const ACT_KINDS = ['tuning', 'order'] as const
export type ActKind = (typeof ACT_KINDS)[number]

/** What `GET /v1/changes` can be asked for. */
export const CHANGE_ASKS = [...ACT_KINDS, 'all'] as const
export type ChangeAsk = (typeof CHANGE_ASKS)[number]

export const CHANGE_DAYS = 30
export const CHANGE_DAYS_MAX = 365
/** An act may be dated at most this far after the read; an earlier time is taken as it is. */
export const CHANGE_AHEAD_MS = 5 * 60_000

const text = (max: number) => z.string().trim().min(1).max(max).refine(isStorable, 'holds a NUL or a lone surrogate')

/** A figure as it was written, with its number and unit when the text is one (`12`, `12 min`, `40%`). */
export const ChangeValue = z.object({ text: z.string(), value: z.number().nullable(), unit: z.string().nullable() })
export type ChangeValue = z.infer<typeof ChangeValue>

/** An act on the machine to record. The same `key` again changes nothing. */
export const ChangeAddBody = z
  .strictObject({
    /** made by the writer, one per act */
    key: text(200),
    /** what was done, in one sentence */
    what: text(1000),
    /** what was meant to move */
    figure: text(200),
    /** a project name, never a path */
    project: text(200)
      .regex(/^[^/\\]+$/, 'a project name, never a path')
      .optional(),
    /** the figure before the act: `14 min`, `15 leads`, or words */
    before: text(200).optional(),
    /** the limit the act repairs, as `<limit>[:<project>]` (`CURE_LIMITS`); other text is stored with a notice */
    limit: text(100).optional(),
    /** a commit, a pull request or a setting it is found by */
    ref: text(300).optional(),
    /** when it was done (ISO 8601); absent: now; never more than five minutes after the read */
    at: z.iso.datetime({ offset: true }).optional(),
    /** where the record came from */
    source: text(200).optional(),
    /** the Issue it was done for; a lead's is filled from its session */
    issue: z.string().min(1).max(64).optional().meta(ISSUE_ID_META),
  })
  .meta({ id: 'ChangeAddBody' })
export type ChangeAddBody = z.infer<typeof ChangeAddBody>

export const ChangeJudgeBody = z
  .strictObject({
    verdict: z.enum(CHANGE_VERDICTS),
    /** the figure after the act; `worked` without one is stored as never measured */
    after: text(200).optional(),
  })
  .meta({ id: 'ChangeJudgeBody' })
export type ChangeJudgeBody = z.infer<typeof ChangeJudgeBody>

export const ChangeView = z.object({
  /** `hand`: written by `change add`; `loop`: a finding of the throughput loop */
  origin: z.enum(['hand', 'loop']),
  /** what `change judge` takes; null for a loop's finding, which the loop judges */
  id: z.number().int().nullable(),
  key: z.string(),
  at: z.string(),
  what: z.string(),
  project: z.string().nullable(),
  issue: z.string().nullable(),
  ref: z.string().nullable(),
  by: z.string(),
  figure: z.string(),
  limit: z.string().nullable(),
  before: ChangeValue.nullable(),
  after: ChangeValue.nullable(),
  verdict: z.enum(CHANGE_WORDS),
  judgedAt: z.string().nullable(),
  source: z.string().nullable(),
  /** the first reading of an act read a second time, whose own `verdict`, `after` and `judgedAt` are the newest */
  first: z.object({ verdict: z.enum(CHANGE_WORDS), after: ChangeValue.nullable(), judgedAt: z.string() }).nullable(),
  kind: z.enum(ACT_KINDS),
  /** when an order ended; null for a tuning, and while the order stands */
  endedAt: z.string().nullable(),
})
export type ChangeView = z.infer<typeof ChangeView>

/** What `change add` and `change judge` answer: the row as it now reads. */
export const ChangeReply = z
  .object({
    change: ChangeView,
    /** false: the key was there and nothing changed (`change judge` answers true) */
    stored: z.boolean(),
    /** set when the answer holds despite a flaw */
    notice: z.string().nullable(),
  })
  .meta({ id: 'ChangeReply' })
export type ChangeReply = z.infer<typeof ChangeReply>

export const ChangesQuery = z.object({
  days: z.coerce.number().int().min(1).max(CHANGE_DAYS_MAX).optional(),
  /** `tuning` (absent): the acts that move a figure and the loop's findings; `order`: the orders of the queue and a machine; `all`: both */
  kind: z.enum(CHANGE_ASKS).optional(),
})

export const ChangesView = z
  .object({ days: z.number().int(), readAt: z.string(), changes: z.array(ChangeView) })
  .meta({ id: 'ChangesView' })
export type ChangesView = z.infer<typeof ChangesView>
