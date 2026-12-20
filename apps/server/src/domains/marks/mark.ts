import type { MarkDisposition, MarkState, MarkView, PageStatus } from '@software-factory/contract'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'

/**
 * A mark: the owner's note on a running page, kept in his words, with the element it points at, the page and the
 * viewport it was made in. It is no Report annotation (those stay on factory.annotations) and no read mark. Its state is
 * derived from its times and its answer, never stored.
 */

/** How long a closed mark is still shown on its page and may be reopened by a new mark on the same element. */
export const REOPEN_DAYS = 14
/** How long a terminal holds a repo's sent marks before they are routed again. */
export const HOLD_HOURS = 12
/**
 * A comment that starts with `[probe]` after any ASCII white space is a test of the path, never routed. One pattern for
 * `isProbe` and the store's SQL (`~`); the class is spelled out, so both engines read it alike.
 */
export const PROBE_PATTERN = '^[ \\t\\n\\r\\f\\v]*\\[probe\\]'

export interface BoundingBox {
  x: number
  y: number
  width: number
  height: number
}

export const CROP_SIDES = ['before', 'after'] as const
export type CropSide = (typeof CROP_SIDES)[number]
/** How often a crop is tried before its failure stands. */
export const CROP_TRIES = 3
/** What a crop's column starts with when its last try failed; any other value is the file's path. */
export const CROP_FAILED = 'crop failed: '

/** The file of a mark's crop; null while there is none. */
export const cropFile = (mark: Pick<MarkRecord, 'cropBefore' | 'cropAfter'>, side: CropSide): string | null => {
  const value = side === 'before' ? mark.cropBefore : mark.cropAfter
  return value === null || value.startsWith(CROP_FAILED) ? null : value
}

/**
 * The page a mark's crop loads: the url the toolbar stored with the mark, which keeps the query and hash it was made on,
 * where it is the same page as the session's; else the session's.
 */
export function cropUrl(mark: Pick<MarkRecord, 'url' | 'payload'>): string {
  const sent = (mark.payload as { url?: unknown } | null)?.url
  if (typeof sent !== 'string') return mark.url
  const own = pageOf(sent)
  const session = pageOf(mark.url)
  return own && session && own.origin === session.origin && own.pathname === session.pathname ? sent : mark.url
}

/** Whether the toolbar marked a fixed element, whose box is in viewport pixels; any other box is in document pixels. */
export const isFixedElement = (mark: Pick<MarkRecord, 'payload'>): boolean =>
  (mark.payload as { isFixed?: unknown } | null)?.isFixed === true

export interface Viewport {
  width: number
  height: number
  dpr: number
}

/** One page the owner marks on. */
export interface MarkSession {
  id: string
  repo: string
  origin: string
  pathname: string
  url: string
  createdAt: Date
}

/** A mark as stored. */
export interface MarkRecord {
  n: number
  key: Key
  sessionId: string
  repo: string
  url: string
  pathname: string
  comment: string
  element: string
  elementPath: string
  fullPath: string | null
  reactComponents: string[]
  sourceFile: string | null
  sourceLoc: string | null
  boundingBox: BoundingBox | null
  viewport: Viewport | null
  /** the whole annotation as the toolbar sent it */
  payload: unknown
  batch: string | null
  issueId: IssueId | null
  holder: string | null
  disposition: MarkDisposition | null
  note: string | null
  reopens: number | null
  cropBefore: string | null
  cropAfter: string | null
  refiled: number
  lostAt: Date | null
  createdAt: Date
  sentAt: Date | null
  answeredAt: Date | null
  closedAt: Date | null
  editedAt: Date | null
  rev: number
}

/** A terminal's hold on a repo's sent marks. */
export interface MarkHold {
  id: number
  repo: string
  terminal: string
  since: Date
  expiresAt: Date
  releasedAt: Date | null
}

type StateFacts = Pick<MarkRecord, 'sentAt' | 'closedAt' | 'disposition'>

/** draft while unsent, closed once closed, answered once it has a disposition, else sent. */
export function stateOf(mark: StateFacts): MarkState {
  if (!mark.sentAt) return 'draft'
  if (mark.closedAt) return 'closed'
  if (mark.disposition) return 'answered'
  return 'sent'
}

/** What the page's panel shows: pending until closed, then resolved for an applied answer and dismissed for the rest. */
export function pageStatus(mark: StateFacts): PageStatus {
  if (stateOf(mark) !== 'closed') return 'pending'
  return mark.disposition === 'applied' ? 'resolved' : 'dismissed'
}

/** The mark's key (D4): the same session, client time, element and words give the same key, so a resent add stores one mark. */
export function markKey(parts: { sessionId: string; clientAt: number; elementPath: string; comment: string }): Key {
  const digest = new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([parts.sessionId, parts.clientAt, parts.elementPath, parts.comment]))
    .digest('hex')
  return `mark:${digest.slice(0, 32)}` as Key
}

/** The page a url is on: its origin and pathname; null for a url that does not parse. */
export function pageOf(url: string): { origin: string; pathname: string } | null {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  return { origin: parsed.origin, pathname: parsed.pathname }
}

const PROBE = new RegExp(PROBE_PATTERN)

export const isProbe = (comment: string): boolean => PROBE.test(comment)

export const markId = (n: number): string => `mark_${n}`

/** A mark as every surface reads it. */
export function markView(mark: MarkRecord): MarkView {
  const iso = (at: Date | null): string | null => at?.toISOString() ?? null
  return {
    id: markId(mark.n),
    repo: mark.repo,
    page: { url: mark.url, pathname: mark.pathname },
    comment: mark.comment,
    element: mark.element,
    elementPath: mark.elementPath,
    fullPath: mark.fullPath,
    reactComponents: mark.reactComponents,
    source: mark.sourceFile ? { file: mark.sourceFile, loc: mark.sourceLoc } : null,
    boundingBox: mark.boundingBox,
    viewport: mark.viewport,
    state: stateOf(mark),
    batch: mark.batch,
    issue: mark.issueId ? issueNumber(mark.issueId) : null,
    holder: mark.holder,
    disposition: mark.disposition,
    note: mark.note,
    reopens: mark.reopens === null ? null : markId(mark.reopens),
    crops: { before: mark.cropBefore, after: mark.cropAfter },
    lost: mark.lostAt !== null,
    createdAt: mark.createdAt.toISOString(),
    sentAt: iso(mark.sentAt),
    answeredAt: iso(mark.answeredAt),
    closedAt: iso(mark.closedAt),
    editedAt: iso(mark.editedAt),
  }
}
