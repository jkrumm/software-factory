import type { MarkDisposition, MarkState } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { BoundingBox, CropSide, MarkHold, MarkRecord, MarkSession, Viewport } from './mark.ts'

/** One screenshot of a mark's element on its page, written to `out`. */
export interface CropRequest {
  /** `mark_<n>`: names the browser session */
  mark: string
  url: string
  /** the element's path as the toolbar wrote it: a selector where it is a unique one */
  selector: string
  /** where the element was, for when the selector finds none or several */
  box: BoundingBox | null
  fixed: boolean
  viewport: { width: number; height: number } | null
  out: string
}

export interface CropCamera {
  crop(request: CropRequest): Promise<Result<void, PortError>>
}

/** A mark as the toolbar adds it: still a draft. */
export interface NewMark {
  key: Key
  sessionId: string
  comment: string
  element: string
  elementPath: string
  fullPath: string | null
  reactComponents: string[]
  sourceFile: string | null
  sourceLoc: string | null
  boundingBox: BoundingBox | null
  payload: unknown
  reopens: number | null
  at: Date
}

/** Where a batch of sent marks goes: an Issue, or a terminal that holds the repo's marks. */
export type MarkRoute = { issueId: IssueId } | { holder: string }

/** A sent mark still open on a closed Issue. */
export interface LeftMark {
  mark: MarkRecord
  /** the Issue closed done after at least one ship: what the mark asked for is on the default branch */
  shipped: boolean
}

export interface MarkFilter {
  repo?: string
  issueId?: IssueId
  batch?: string
  state?: MarkState
  /** the answer it has: any of these */
  dispositions?: readonly MarkDisposition[]
  /** the number of the chat message that carries it */
  threadMessage?: number
  limit: number
}

/**
 * The marks' tables on one transaction's connection. Every write to a mark sets its `rev` to the next value of one
 * sequence, so a page reads what changed above the last rev it saw. A write that finds nothing to change returns null.
 */
export interface MarkStore {
  /** a session by its id */
  page(id: string): Promise<MarkSession | null>
  /** the session of a repo's page (origin and pathname), opened with this id and url when there is none yet */
  session(input: {
    id: string
    repo: string
    origin: string
    pathname: string
    url: string
    at: Date
  }): Promise<MarkSession>
  /** a draft on its session's page; a key already stored returns the stored mark */
  add(mark: NewMark): Promise<MarkRecord>
  get(n: number): Promise<MarkRecord | null>
  /** a session's marks that are not closed, oldest first */
  ofSession(sessionId: string): Promise<MarkRecord[]>
  /** new words on a mark that is not closed; `key` is the one the new words give, absent: the key stays */
  editComment(n: number, comment: string, at: Date, key?: Key): Promise<MarkRecord | null>
  /** removes a draft; false for a sent mark or none */
  deleteDraft(n: number): Promise<boolean>
  /** every draft of the session becomes sent, as one batch, with the viewport it was sent from */
  send(sessionId: string, input: { batch: string; viewport: Viewport; at: Date }): Promise<MarkRecord[]>
  /** a batch's sent marks go to an Issue or a holder */
  route(batch: string, to: MarkRoute): Promise<MarkRecord[]>
  /** the given marks that are sent and unanswered go to an Issue or a holder; the rest of their batch stays as it is */
  routeMarks(ns: readonly number[], to: MarkRoute): Promise<MarkRecord[]>
  /** the given marks that reached nobody yet keep the chat and message their batch went to */
  toChat(ns: readonly number[], to: { thread: number; message: number }): Promise<void>
  /** sent marks of a chat with no answer and no Issue whose message was stored before `before`; no probe */
  unfiledInChats(before: Date): Promise<MarkRecord[]>
  /** the lead's answer on a sent or answered mark */
  dispose(
    n: number,
    answer: { disposition: MarkDisposition; note: string | null; at: Date },
  ): Promise<MarkRecord | null>
  close(n: number, at: Date): Promise<MarkRecord | null>
  /** a sent mark, answered or not: the answer (if any) is turned back, it is sent again and counts one more refiling */
  returnToSent(n: number): Promise<MarkRecord | null>
  /** its element is no longer found on the page */
  markLost(n: number, at: Date): Promise<MarkRecord | null>
  /** a crop's path, before the change or after it; an absent side stays as it is */
  setCrop(n: number, crop: { before?: string; after?: string }): Promise<MarkRecord | null>
  /**
   * The crops still to take, oldest mark first, each side tried fewer than CROP_TRIES times: before the change for a sent
   * mark that is not closed, its Issue not yet shipped once; after it for a mark answered applied whose Issue closed done with a ship.
   */
  cropsOwed(limit: number): Promise<{ mark: MarkRecord; side: CropSide }[]>
  /** counts one try of a mark's crop; false once it has had CROP_TRIES */
  claimCrop(n: number, side: CropSide): Promise<boolean>
  /** newest first */
  list(filter: MarkFilter): Promise<MarkRecord[]>
  /** the sent marks of closed Issues that are neither closed nor lost, oldest first */
  ofClosedIssues(limit: number): Promise<LeftMark[]>
  /** sent marks with a batch that reached no Issue and no holder, sent before `before`; probes are never routed */
  unrouted(before: Date): Promise<MarkRecord[]>
  /** the marks of a repo's page closed within REOPEN_DAYS of `now`, newest first */
  answersFor(input: { repo: string; pathname: string; now: Date }): Promise<MarkRecord[]>
  /** the newest mark on the same element of the page closed within REOPEN_DAYS of `now` */
  reopenCandidate(input: { repo: string; pathname: string; elementPath: string; now: Date }): Promise<MarkRecord | null>
  /** a session's marks written after `rev`, in the order written */
  changesAfter(sessionId: string, rev: number): Promise<MarkRecord[]>
  /** a terminal holds the repo's marks for HOLD_HOURS from `at`; it replaces the repo's live hold */
  hold(input: { repo: string; terminal: string; at: Date }): Promise<MarkHold>
  /** ends the repo's live hold; false when there is none */
  release(repo: string, at: Date): Promise<boolean>
  /** the repo's hold that is neither released nor expired at `now` */
  liveHold(repo: string, now: Date): Promise<MarkHold | null>
}
