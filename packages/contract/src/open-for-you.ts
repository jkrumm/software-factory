import * as z from 'zod'

/**
 * What is open for the owner to read: the artifacts addressed to him, not a lead's evidence. `GET /v1/open-for-you`.
 * `addressedToOwner` is the one rule; the server's list and the Console import it, so neither says it again.
 */

const at = z.string().describe('an ISO timestamp')

/** What the rule needs of an artifact: the list's summary has it, so does a row read from the table. */
export interface ArtifactAddress {
  /** the Issue that owns it; null for a standalone artifact (`artifact new`) */
  issueId: string | null
  kind: string
  /** when `artifact retire` hid it; null while it is shown */
  retiredAt: string | Date | null
  /** it was handed over with `--comments-within`, or the owner has a comment on it, answered or not */
  asks: boolean
}

/** What the rule needs of a collection: its pages (a retired page is not one). */
export interface CollectionAddress {
  members: readonly ArtifactAddress[]
}

const isCollection = (subject: ArtifactAddress | CollectionAddress): subject is CollectionAddress =>
  'members' in subject

/** A lead's evidence: a Report an Issue owns. It is read on its Issue, never addressed to the owner. */
export const isLeadEvidence = (artifact: Pick<ArtifactAddress, 'issueId' | 'kind'>): boolean =>
  artifact.issueId !== null && artifact.kind === 'report'

/**
 * Whether a subject is addressed to the owner. An artifact is when it is a Report no Issue owns (made by `artifact new`),
 * not retired, and it asks something of him or he commented on it; a collection is when one of its pages is. A lead's
 * evidence (an Issue owns it), a Spec or Concept (owned by an Issue; one that waits for his verdict is already in Needs
 * you), a finished Spec and a Report that asks nothing are not.
 */
export function addressedToOwner(subject: ArtifactAddress | CollectionAddress): boolean {
  if (isCollection(subject)) return subject.members.some(addressedToOwner)
  return subject.issueId === null && subject.kind === 'report' && subject.retiredAt === null && subject.asks
}

/** The order of the list: what he has not opened, then what has comments waiting, then what changed since he looked. */
export const OPEN_FOR_YOU_STATES = ['unread', 'comments-open', 'changed'] as const
export type OpenForYouState = (typeof OPEN_FOR_YOU_STATES)[number]

export const OpenForYouItem = z
  .strictObject({
    kind: z.enum(['artifact', 'collection']),
    id: z.string(),
    title: z.string(),
    project: z.string(),
    /** when it was made */
    filedAt: at,
    /** `unread`: never opened; `comments-open`: his comments the lead has not answered; `changed`: revised, replied to or given a page since he looked */
    state: z.enum(OPEN_FOR_YOU_STATES),
    /** a collection's pages he has opened of all its pages; null for an artifact */
    progress: z.strictObject({ read: z.number().int().min(0), total: z.number().int().min(0) }).nullable(),
    /** his comments on it (on its pages, for a collection) and how many of them the lead answered */
    comments: z.strictObject({ owner: z.number().int().min(0), answered: z.number().int().min(0) }),
    /** the line a list shows, built in code: "Lens round 3, 0 of 6 read" */
    words: z.string(),
    /** a work repo's words are replaced for the read token */
    redacted: z.boolean(),
  })
  .meta({ id: 'OpenForYouItem' })
export type OpenForYouItem = z.infer<typeof OpenForYouItem>

/** Unread first, then comments open, then changed; newest first within each. */
export const OpenForYouModel = z.strictObject({ at, items: z.array(OpenForYouItem) }).meta({ id: 'OpenForYouModel' })
export type OpenForYouModel = z.infer<typeof OpenForYouModel>
