import type { MarkSubmitAnswer, MarkSubmitBody } from '@software-factory/contract'
import { isProbe, type MarkRecord } from '../domains/marks/mark.ts'
import type { MarkStore } from '../domains/marks/ports.ts'
import { batchFacts, batchTitle, holdNote } from '../domains/marks/route.ts'
import type { Terminals } from '../domains/leads/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import { type IdSource, type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type PortError, portError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { NewIssueInput } from './issue-new.ts'
import type { Threads } from './threads.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** How long a mark in a chat's message may stay with no answer and no Issue before `routeUnrouted` files it. */
const CHAT_UNFILED_MS = 30 * 60_000
/** How long a sent batch may wait with no Issue and no holder before `routeUnrouted` takes it: the Send's own routing is under way. */
const UNROUTED_GRACE_MS = 60_000
/** What `Terminals.type` says of a terminal that has finished (adapters/hc/terminals.ts: "<terminal> has finished; nothing was typed"). */
export const FINISHED = /\bhas finished\b/
/** How many marks a look reads at once. */
const LOOK_LIMIT = 1_000

export interface MarksSendDeps {
  uow: UnitOfWork<{ marks: MarkStore }>
  clock: Clock
  ids: IdSource
  /** the filing path the bump pass files through: a refusal comes back as it is */
  file(input: NewIssueInput): Promise<Result<{ issue: { id: IssueId }; filed: boolean }, unknown>>
  /** types into the terminal of a hold; it opens no transaction */
  type: Terminals['type']
  /** sends a batch to the chat its page belongs to; absent: no chats are wired */
  chat?: Threads['sendMarks'] | undefined
}

/** Who a Send's message is from: the owner's own device, else the host. */
export type SendAuthor = 'owner' | 'host'

export type MarkFileError =
  /** no sent mark of this batch that the caller may file */
  | { kind: 'unknown_batch'; batch: string }
  | { kind: 'not_in_batch'; batch: string; n: number }
  /** every named mark is answered and none has an Issue */
  | { kind: 'nothing_open'; batch: string }

interface Routed {
  routed: MarkSubmitAnswer['routed']
  issue: IssueId | null
}

/** What `fromChat` made of its marks: `filed` false for a repeat. */
export interface FiledMarks {
  issue: IssueId
  marks: number[]
  filed: boolean
}

const NONE: Routed = { routed: 'none', issue: null }

/** The batches of marks, in the order each first appears. */
function byBatch(marks: readonly MarkRecord[]): Map<string, MarkRecord[]> {
  const batches = new Map<string, MarkRecord[]>()
  for (const mark of marks) {
    if (mark.batch === null) continue
    batches.set(mark.batch, [...(batches.get(mark.batch) ?? []), mark])
  }
  return batches
}

/**
 * What Send does with the marks the owner made on a page (plan marks D7, D8, D16): the page's drafts become one batch, and
 * the batch goes to the chat its page belongs to as one message; where no chat of the product is on, to the planning
 * session that holds the repo as one typed note, or else it becomes one Issue with his words verbatim. A sent mark is
 * never left with nobody (`routeUnrouted` takes any that is, and any a chat left open for 30 minutes). The note is typed
 * and the Issue filed outside any transaction, each under a key, so a repeated call files nothing twice.
 */
export function marksSend(deps: MarksSendDeps) {
  const { uow, clock, ids } = deps
  const read = <T>(work: (marks: MarkStore) => Promise<T>) => uow.run(async ({ marks }) => ok(await work(marks)))

  /** The Issue of these marks (one batch), filed under `issueKey`; a key filed before answers its Issue. */
  async function fileIssue(marks: readonly MarkRecord[], issueKey: Key): Promise<Result<IssueId, PortError>> {
    const [first] = marks
    if (!first) return err(portError('refused', 'no marks to file'))
    const reopened = await read(async (store) => {
      const found = new Map<number, MarkRecord>()
      for (const mark of marks) {
        const old = mark.reopens === null ? null : await store.get(mark.reopens)
        if (old) found.set(old.n, old)
      }
      return found
    })
    if (!reopened.ok) return reopened
    const filed = await deps.file({
      repo: first.repo,
      title: batchTitle(marks),
      facts: batchFacts(marks, reopened.value),
      key: issueKey,
      seat: { role: 'lead' },
      source: 'request',
      after: [],
      actor: 'factory',
    })
    if (!filed.ok) return err(portError('refused', JSON.stringify(filed.error).slice(0, 300)))
    return ok(filed.value.issue.id)
  }

  /** One note to the terminal that holds the repo; false when there is no live hold or the note did not arrive. */
  async function toHolder(marks: readonly MarkRecord[], batch: string): Promise<boolean> {
    const [first] = marks
    if (!first) return false
    const hold = await read((store) => store.liveHold(first.repo, clock.now()))
    if (!hold.ok || hold.value === null) return false
    const { terminal } = hold.value
    const typed = await deps.type({
      terminal,
      text: holdNote({ count: marks.length, pathname: first.pathname, batch }),
      force: true,
    })
    if (!typed.ok) {
      reportLine('warn', `marks: no note typed to ${terminal}: ${typed.error.detail}`, 'marks.hold_failed', {
        kind: typed.error.kind,
      })
      // A finished terminal holds nothing: the hold ends, and the Issue is filed. The hc adapter answers `gone` for a failed call
      // too (adapters/hc/terminals.ts `asPortError`), and a hiccup must not end a hold that lives: only its "has finished" counts.
      if (typed.error.kind === 'gone' && FINISHED.test(typed.error.detail)) {
        await read((store) => store.release(first.repo, clock.now()))
      }
      return false
    }
    if (typed.value !== 'typed') return false
    const recorded = await read((store) =>
      store.routeMarks(
        marks.map((mark) => mark.n),
        { holder: terminal },
      ),
    )
    if (!recorded.ok) reportLine('warn', `marks: ${recorded.error.detail}`, 'marks.hold_unrecorded')
    return recorded.ok
  }

  /**
   * One batch's marks go to their page's chat or the holder (when `hold`), else become one Issue under `issueKey`. A probe
   * is never routed.
   * A typing that fails, like no hold, files the Issue.
   */
  async function routeBatch(input: {
    batch: string
    marks: readonly MarkRecord[]
    issueKey: Key
    hold: boolean
    author: SendAuthor
  }): Promise<Result<Routed, PortError>> {
    const marks = input.marks.filter((mark) => !isProbe(mark.comment))
    if (marks.length === 0) return ok(NONE)
    const [first] = marks
    if (input.hold && deps.chat && first) {
      const sent = await deps.chat({ repo: first.repo, batch: input.batch, marks, author: input.author })
      if (!sent.ok) return sent
      if (sent.value !== null) return ok({ routed: 'chat', issue: null })
    }
    if (input.hold && (await toHolder(marks, input.batch))) return ok({ routed: 'holder', issue: null })
    const issue = await fileIssue(marks, input.issueKey)
    if (!issue.ok) return issue
    const routed = await read((store) =>
      store.routeMarks(
        marks.map((mark) => mark.n),
        { issueId: issue.value },
      ),
    )
    return routed.ok ? ok({ routed: 'issue', issue: issue.value }) : routed
  }

  const answerOf = (batch: string | null, count: number, routed: Routed): MarkSubmitAnswer => ({
    batch,
    marks: count,
    routed: routed.routed,
    issue: routed.issue === null ? null : issueNumber(routed.issue),
  })

  return {
    /**
     * Send on a page: its drafts become one batch (the viewport it was sent from) and the batch is routed. With no draft left
     * the answer is the page's newest batch as it stands, with marks 0, and nothing is routed again.
     */
    async submit(input: {
      repo: string
      url: string
      origin: string
      pathname: string
      viewport: MarkSubmitBody['viewport']
      author: SendAuthor
    }): Promise<Result<MarkSubmitAnswer, PortError>> {
      const { repo, url, origin, pathname, viewport, author } = input
      const sent = await uow.run(async ({ marks }) => {
        const at = clock.now()
        const session = await marks.session({ id: ids.next('marksession'), repo, origin, pathname, url, at })
        const taken = await marks.send(session.id, { batch: ids.next('batch'), viewport, at })
        if (taken.length > 0) return ok({ taken, earlier: [] as MarkRecord[] })
        const open = (await marks.ofSession(session.id)).filter((mark) => mark.batch !== null)
        const newest = open.reduce<MarkRecord | null>(
          (best, mark) =>
            best === null || (mark.sentAt?.getTime() ?? 0) >= (best.sentAt?.getTime() ?? 0) ? mark : best,
          null,
        )
        return ok({ taken, earlier: open.filter((mark) => mark.batch === newest?.batch) })
      })
      if (!sent.ok) return sent
      const { taken, earlier } = sent.value
      const batch = taken[0]?.batch
      if (batch) {
        const routed = await routeBatch({ batch, marks: taken, issueKey: key('marks', batch), hold: true, author })
        return routed.ok ? ok(answerOf(batch, taken.length, routed.value)) : routed
      }
      // a batch whose first routing failed has no Issue and no holder yet: the repeat takes it again, under the same keys
      // older than the window routeUnrouted uses: a first Send still typing or filing has not recorded either yet
      const settled = clock.now().getTime() - UNROUTED_GRACE_MS
      const waiting = earlier.filter(
        (mark) =>
          mark.issueId === null &&
          mark.holder === null &&
          mark.thread === null &&
          (mark.sentAt?.getTime() ?? 0) < settled,
      )
      const earlierBatch = earlier[0]?.batch
      if (earlierBatch && waiting.length > 0) {
        const routed = await routeBatch({
          batch: earlierBatch,
          marks: waiting,
          issueKey: key('marks', earlierBatch),
          hold: true,
          author,
        })
        if (!routed.ok) return routed
        if (routed.value.routed !== 'none') return ok(answerOf(earlierBatch, 0, routed.value))
      }
      const issue = earlier.find((mark) => mark.issueId !== null)?.issueId ?? null
      const routed: Routed = issue
        ? { routed: 'issue', issue }
        : earlier.some((mark) => mark.holder !== null)
          ? { routed: 'holder', issue: null }
          : earlier.some((mark) => mark.thread !== null)
            ? { routed: 'chat', issue: null }
            : NONE
      return ok(answerOf(earlier[0]?.batch ?? null, 0, routed))
    },

    /**
     * Every sent batch that reached no Issue and no holder in 60 s goes through the routing again. Sent marks of a holder
     * whose hold has ended (released, expired, its terminal gone) and that nobody answered become one Issue, as do those of
     * a chat's message with no answer and no Issue after 30 minutes.
     */
    async routeUnrouted(): Promise<Result<{ batches: number; failed: number }, PortError>> {
      const now = clock.now()
      const look = await read(async (store) => {
        const waiting = await store.unrouted(new Date(now.getTime() - UNROUTED_GRACE_MS))
        const live = new Map<string, string | null>()
        const ended: MarkRecord[] = []
        for (const mark of await store.list({ state: 'sent', limit: LOOK_LIMIT })) {
          if (mark.holder === null || isProbe(mark.comment)) continue
          if (!live.has(mark.repo)) live.set(mark.repo, (await store.liveHold(mark.repo, now))?.terminal ?? null)
          if (live.get(mark.repo) !== mark.holder) ended.push(mark)
        }
        const unfiled = await store.unfiledInChats(new Date(now.getTime() - CHAT_UNFILED_MS))
        return { waiting, ended, unfiled }
      })
      if (!look.ok) return look
      let batches = 0
      let failed = 0
      const done = new Set<string>()
      // a Send's author is gone by now: the message of a late one is the host's, which is nobody's word
      const passes = [
        { marks: look.value.waiting, hold: true },
        { marks: look.value.ended, hold: false },
        { marks: look.value.unfiled, hold: false },
      ]
      for (const { marks, hold } of passes) {
        for (const [batch, group] of byBatch(marks)) {
          if (done.has(batch)) continue
          done.add(batch)
          const routed = await routeBatch({ batch, marks: group, issueKey: key('marks', batch), hold, author: 'host' })
          if (routed.ok) batches += 1
          else {
            failed += 1
            reportLine('warn', `marks: batch ${batch} not routed: ${routed.error.detail}`, 'marks.route_failed', {
              kind: routed.error.kind,
            })
          }
        }
      }
      return ok({ batches, failed })
    },

    /**
     * One Issue of a batch's open marks, or of those named: what the agent of a chat files (`thread`: only marks sent to
     * its chat). The same marks again answer the Issue they have.
     */
    async fromChat(
      this: void,
      input: {
        batch: string
        ns?: readonly number[] | undefined
        thread?: number | undefined
      },
    ): Promise<Result<FiledMarks, MarkFileError | PortError>> {
      const { batch, thread } = input
      const look = await read((store) => store.list({ batch, limit: LOOK_LIMIT }))
      if (!look.ok) return look
      const mine = look.value
        .filter((mark) => thread === undefined || mark.thread === thread)
        .filter((mark) => mark.sentAt !== null && !isProbe(mark.comment))
        .toSorted((a, b) => a.n - b.n)
      if (mine.length === 0) return err({ kind: 'unknown_batch', batch })
      const strange = input.ns?.find((n) => !mine.some((mark) => mark.n === n))
      if (strange !== undefined) return err({ kind: 'not_in_batch', batch, n: strange })
      const named = input.ns ? mine.filter((mark) => input.ns?.includes(mark.n)) : mine
      const open = named.filter((mark) => mark.issueId === null && mark.disposition === null && mark.closedAt === null)
      const numbers = (marks: readonly MarkRecord[]) => marks.map((mark) => mark.n)
      if (open.length === 0) {
        const filed = named.find((mark) => mark.issueId !== null)?.issueId
        return filed
          ? ok({ issue: filed, marks: numbers(named.filter((mark) => mark.issueId === filed)), filed: false })
          : err({ kind: 'nothing_open', batch })
      }
      const issue = await fileIssue(open, key('marks', batch, 'file', numbers(open).join('-')))
      if (!issue.ok) return issue
      const moved = await read((store) => store.routeMarks(numbers(open), { issueId: issue.value }))
      return moved.ok ? ok({ issue: issue.value, marks: numbers(open), filed: true }) : moved
    },

    /**
     * The Issue ended with marks it did not answer (or answered `applied` with no ship): they come back as sent and go to one
     * new Issue, once. A mark already refiled once is lost instead: its element is not found, it is not filed again.
     */
    async refileMarks(issue: IssueId): Promise<Result<{ refiled: number; lost: number }, PortError>> {
      const look = await read((store) => store.list({ issueId: issue, limit: LOOK_LIMIT }))
      if (!look.ok) return look
      const owed = look.value.filter(
        (mark) =>
          mark.sentAt !== null &&
          mark.closedAt === null &&
          mark.lostAt === null &&
          !isProbe(mark.comment) &&
          (mark.disposition === null || mark.disposition === 'applied'),
      )
      const lost = owed.filter((mark) => mark.refiled >= 1)
      const lostAt = clock.now()
      const marked = await uow.run(async ({ marks }) => {
        for (const mark of lost) await marks.markLost(mark.n, lostAt)
        return ok(undefined)
      })
      if (!marked.ok) return marked
      let refiled = 0
      for (const [batch, group] of byBatch(owed.filter((mark) => mark.refiled < 1))) {
        // the Issue is filed before any mark moves: a failure here leaves the marks as they were, and a replay counts nothing twice
        const filed = await fileIssue(group, key('marks', 'refile', issue, batch))
        if (!filed.ok) return filed
        const moved = await uow.run(async ({ marks }) => {
          for (const mark of group) await marks.returnToSent(mark.n)
          await marks.routeMarks(
            group.map((mark) => mark.n),
            { issueId: filed.value },
          )
          return ok(undefined)
        })
        if (!moved.ok) return moved
        refiled += group.length
      }
      return ok({ refiled, lost: lost.length })
    },
  }
}

export type MarksSend = ReturnType<typeof marksSend>
