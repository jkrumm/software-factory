import * as z from 'zod'
import { DISPOSITIONS } from './checkpoints.ts'
import { ISSUE_ID_META } from './issues.ts'

/** Where a mark the owner made on a running page stands; derived from its times and its answer, never stored. */
export const MARK_STATES = ['draft', 'sent', 'answered', 'closed'] as const
export type MarkState = (typeof MARK_STATES)[number]

/**
 * A comment that starts with `[probe]` after any ASCII white space is a test of the path: never routed, never listed for
 * the owner. One pattern for the server, its SQL (`~`) and the Console; the class is spelled out, so both engines read it
 * alike.
 */
export const PROBE_PATTERN = '^[ \\t\\n\\r\\f\\v]*\\[probe\\]'

/** What a crop's stored value starts with when its last try failed; any other value is the file's path. */
export const CROP_FAILED = 'crop failed: '

/** What the page's panel shows of a mark: pending until closed, then resolved (applied) or dismissed (deferred, declined). */
export const PAGE_STATUSES = ['pending', 'resolved', 'dismissed'] as const
export type PageStatus = (typeof PAGE_STATUSES)[number]

/** How a lead answered a mark: the dispositions of a Report annotation. */
export type MarkDisposition = (typeof DISPOSITIONS)[number]

const Iso = z.string()

/** A mark on a running page: the owner's words, the element, its page and viewport, its state, its answer and its Issue. */
export const MarkView = z
  .object({
    /** mark_<n> */
    id: z.string().regex(/^mark_[1-9][0-9]*$/),
    repo: z.string(),
    page: z.object({ url: z.string(), pathname: z.string() }),
    comment: z.string(),
    element: z.string(),
    elementPath: z.string(),
    fullPath: z.string().nullable(),
    reactComponents: z.array(z.string()),
    /** the element's data-src-file and data-src-loc; null when the page does not carry them */
    source: z.object({ file: z.string(), loc: z.string().nullable() }).nullable(),
    boundingBox: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullable(),
    /** set when the mark is sent */
    viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }).nullable(),
    state: z.enum(MARK_STATES),
    batch: z.string().nullable(),
    /** the Issue number it was routed to */
    issue: z.number().int().nullable(),
    holder: z.string().nullable(),
    /** the chat its batch was sent to, and the number of the message there */
    chat: z.number().int().nullable(),
    message: z.number().int().nullable(),
    disposition: z.enum(DISPOSITIONS).nullable(),
    note: z.string().nullable(),
    /** the closed mark of the same element this one reopens */
    reopens: z.string().nullable(),
    crops: z.object({ before: z.string().nullable(), after: z.string().nullable() }),
    /** its element is no longer found on the page */
    lost: z.boolean(),
    createdAt: Iso,
    sentAt: Iso.nullable(),
    answeredAt: Iso.nullable(),
    closedAt: Iso.nullable(),
    editedAt: Iso.nullable(),
  })
  .meta({ id: 'MarkView' })
export type MarkView = z.infer<typeof MarkView>

// The toolbar's calls on the marks listener (plan marks D3): its wire shapes, not the factory's.

/** `POST sessions`: the page the toolbar is mounted on. */
export const MarkSessionBody = z.object({ url: z.string().max(1500) })

/**
 * `POST sessions/:id/annotations`: the whole annotation. Only what the factory reads is named; the mark keeps every other
 * key as sent, and a named optional key of another shape is read as absent.
 */
export const MarkAnnotationBody = z.looseObject({
  comment: z.string().min(1),
  element: z.string().min(1),
  /** bounded: it is indexed */
  elementPath: z.string().min(1).max(1000),
  /** the client's time of the mark, milliseconds: part of what makes a re-posted mark the same one */
  timestamp: z.number().optional().catch(undefined),
  fullPath: z.string().optional().catch(undefined),
  /** `<App> <StatCard>` as the toolbar writes it, or a list */
  reactComponents: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .catch(undefined),
  boundingBox: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .optional()
    .catch(undefined),
  attributes: z.record(z.string(), z.unknown()).optional().catch(undefined),
})
export type MarkAnnotationBody = z.infer<typeof MarkAnnotationBody>

/** `PATCH annotations/:id`: new words on a draft. */
export const MarkCommentBody = z.object({ comment: z.string().min(1) })

/** `GET answers?path=`: what became of a page's marks closed lately, newest first. */
export const MarkAnswers = z.object({
  answers: z.array(
    z.object({
      id: z.string(),
      comment: z.string(),
      disposition: z.enum(DISPOSITIONS).nullable(),
      note: z.string().nullable(),
      issue: z.number().int().nullable(),
      closedAt: Iso,
    }),
  ),
})
export type MarkAnswers = z.infer<typeof MarkAnswers>

/**
 * `POST submit`: what the toolbar's onSubmit posts when the owner presses Send (plan marks D7). The stored marks are the
 * truth: `output` and `annotations` are read for nothing, and the page's viewport is the one the batch is stored with.
 */
export const MarkSubmitBody = z.object({
  url: z.string().max(1500),
  output: z.string().optional().catch(undefined),
  annotations: z.array(z.unknown()).optional().catch(undefined),
  viewport: z.object({
    width: z.number().int().min(0).max(100_000),
    height: z.number().int().min(0).max(100_000),
    dpr: z.number().min(0).max(100),
  }),
  userAgent: z.string().max(1000).optional().catch(undefined),
})
export type MarkSubmitBody = z.infer<typeof MarkSubmitBody>

/**
 * What a Send became: the batch (null when the page has no sent mark at all), how many drafts it took (0 for a repeat),
 * and where the batch went: the page's chat (`chat`), a planning session that holds the repo (`holder`), an Issue, or
 * nowhere yet (`none`).
 */
export const MarkSubmitAnswer = z.object({
  batch: z.string().nullable(),
  marks: z.number().int().min(0),
  routed: z.enum(['chat', 'holder', 'issue', 'none']),
  issue: z.number().int().nullable(),
})
export type MarkSubmitAnswer = z.infer<typeof MarkSubmitAnswer>

/** `mark_12` or the bare `12`: the way a lead names a mark. */
export const MarkRef = z
  .string()
  .regex(/^(mark_)?[1-9][0-9]*$/, 'a mark is mark_<n> or <n>')
  .transform((text) => Number(text.replace(/^mark_/, '')))
  .meta({ id: 'MarkRef' })

// The `factory mark` verbs of a lead and of a planning session that holds a repo (plan marks D10, D12, D14).

/** What `mark list --state` takes: open (sent, no answer), answered (applied or declined), deferred, all (drafts too). */
export const MARK_LIST_STATES = ['open', 'answered', 'deferred', 'all'] as const
export type MarkListState = (typeof MARK_LIST_STATES)[number]

export const MarkListQuery = z.object({
  repo: z.string().min(1).optional(),
  issue: z.string().meta(ISSUE_ID_META).optional(),
  batch: z.string().min(1).optional(),
  /** the number of a chat message: the marks it carries, a passed or split copy as well as the one first sent */
  message: z.coerce.number().int().positive().optional(),
  /** absent: open */
  state: z.enum(MARK_LIST_STATES).optional(),
})
export type MarkListQuery = z.infer<typeof MarkListQuery>

export const MarkList = z.object({ marks: z.array(MarkView) }).meta({ id: 'MarkList' })
export type MarkList = z.infer<typeof MarkList>

/** The answer to a mark; the page later shows the note as what is true now, so every disposition needs one. */
export const MarkReplyBody = z
  .object({
    disposition: z.enum(DISPOSITIONS),
    note: z.string().trim().min(1).max(600),
    /** the lead's attempt; a mark of an Issue needs it */
    attempt: z.number().int().min(1).optional(),
  })
  .meta({ id: 'MarkReplyBody' })
export type MarkReplyBody = z.infer<typeof MarkReplyBody>

/** One Issue of a batch's open marks, or of those `marks` names (`3,4` or `mark_3,mark_4`). */
export const MarkFileBody = z
  .object({
    batch: z.string().min(1).max(200),
    marks: z
      .string()
      .regex(/^(mark_)?[1-9][0-9]*(,(mark_)?[1-9][0-9]*)*$/, 'marks are <n> or mark_<n>, split by commas')
      .optional(),
  })
  .meta({ id: 'MarkFileBody' })
export type MarkFileBody = z.infer<typeof MarkFileBody>

/** The Issue and the marks in it; `filed` is false when they had it already. */
export const MarkFileReply = z
  .object({ issue: z.string(), marks: z.array(z.string()), filed: z.boolean() })
  .meta({ id: 'MarkFileReply' })
export type MarkFileReply = z.infer<typeof MarkFileReply>

/** A terminal takes a repo's sent marks for 12 hours. */
export const HoldBody = z
  .object({ repo: z.string().min(1), terminal: z.string().min(1).max(200) })
  .meta({ id: 'HoldBody' })
export type HoldBody = z.infer<typeof HoldBody>

export const ReleaseBody = z.object({ repo: z.string().min(1) }).meta({ id: 'ReleaseBody' })
export type ReleaseBody = z.infer<typeof ReleaseBody>

export const MarkHoldView = z
  .object({ repo: z.string(), terminal: z.string(), since: Iso, expiresAt: Iso })
  .meta({ id: 'MarkHoldView' })
export type MarkHoldView = z.infer<typeof MarkHoldView>

/** The repo's live hold (null: none) and why a note would not reach its terminal now (null: it would). */
export const MarkHolderView = z
  .object({ hold: MarkHoldView.nullable(), unreachable: z.string().nullable() })
  .meta({ id: 'MarkHolderView' })
export type MarkHolderView = z.infer<typeof MarkHolderView>

/** `released` is false when the repo had no live hold. */
export const MarkReleaseReply = z.object({ repo: z.string(), released: z.boolean() }).meta({ id: 'MarkReleaseReply' })
export type MarkReleaseReply = z.infer<typeof MarkReleaseReply>
