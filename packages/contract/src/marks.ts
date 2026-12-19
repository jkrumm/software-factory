import * as z from 'zod'
import { DISPOSITIONS } from './checkpoints.ts'

/** Where a mark the owner made on a running page stands; derived from its times and its answer, never stored. */
export const MARK_STATES = ['draft', 'sent', 'answered', 'closed'] as const
export type MarkState = (typeof MARK_STATES)[number]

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

/** `mark_12` or the bare `12`: the way a lead names a mark. */
export const MarkRef = z
  .string()
  .regex(/^(mark_)?[1-9][0-9]*$/, 'a mark is mark_<n> or <n>')
  .transform((text) => Number(text.replace(/^mark_/, '')))
  .meta({ id: 'MarkRef' })
