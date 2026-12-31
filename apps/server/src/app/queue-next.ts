import { UNSTARTED_ISSUE_STATES } from '@software-factory/contract'
import {
  NEXT_NOTICE_AT,
  type NextEnd,
  nextChangeKey,
  nextEndOf,
  type NextEntry,
} from '../domains/capacity/queue-next.ts'
import { type PlanHold, planHolds } from '../domains/planning/slate.ts'
import type { QueueStates } from '../domains/capacity/queue-state.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import { projectOf } from '../kernel/project-of.ts'
import { laterPlansOf } from './plan-later.ts'

/** What an entry's end is read from. */
export interface NextFacts {
  next: readonly NextEntry[]
  issues: readonly { id: IssueId; state: string; project: string | null }[]
  states: Pick<QueueStates, 'switches'>
  securityFixes: ReadonlySet<IssueId>
  planHolds: ReadonlyMap<IssueId, PlanHold>
}

const endedNow = (issue: IssueId, facts: NextFacts): NextEnd | null => {
  const row = facts.issues.find((one) => one.id === issue)
  const productPaused =
    row?.project != null && facts.states.switches.get(row.project)?.paused === true && !facts.securityFixes.has(issue)
  return nextEndOf({
    open: row !== undefined,
    // `waiting` is entered from a lead's attempt, so it has started too: only settling and queued have not
    started: row !== undefined && !(UNSTARTED_ISSUE_STATES as readonly string[]).includes(row.state),
    paused: productPaused || facts.planHolds.get(issue)?.status === 'paused',
  })
}

/** Ends the Issue's open entry and its change; an undone one reads taken back. Null: it had none. */
export async function endNext(
  stores: Pick<PlanningStores, 'capacity' | 'changes'>,
  issue: IssueId,
  how: NextEnd,
  at: Date,
): Promise<NextEntry | null> {
  const ended = await stores.capacity.endNext(issue, how, at)
  if (ended) await stores.changes.end(nextChangeKey(ended), at, how === 'undone' ? 'taken back' : null)
  return ended
}

/** A lead that was moved up a seat or off its host or account gives its Issue the place back, until the next attempt starts. */
export async function reopenMoved(stores: Pick<PlanningStores, 'capacity' | 'changes'>): Promise<void> {
  for (const entry of await stores.capacity.reopenMoved()) await stores.changes.reopen(nextChangeKey(entry))
}

/** Ends every entry whose Issue closed, started or is held by a pause, and takes it out of `facts.next`. */
export async function sweepNext(
  stores: Pick<PlanningStores, 'capacity' | 'changes'>,
  facts: NextFacts & { now: Date; next: NextEntry[] },
): Promise<void> {
  const ended = facts.next.flatMap((entry) => {
    const how = endedNow(entry.issue, facts)
    return how === null ? [] : [{ entry, how }]
  })
  for (const { entry, how } of ended) {
    await endNext(stores, entry.issue, how, facts.now)
    facts.next.splice(facts.next.indexOf(entry), 1)
  }
}

async function factsOf(stores: PlanningStores, now: Date): Promise<NextFacts> {
  const projects = await stores.planning.projects()
  const rows = await stores.reads.open()
  return {
    next: await stores.capacity.nextEntries(),
    issues: rows.map((row) => ({ ...row, project: projectOf(projects, row.repo)?.name ?? null })),
    states: await stores.capacity.queueStates(now),
    securityFixes: new Set(await stores.reads.securityFixIssues()),
    planHolds: planHolds(
      await stores.planning.issuePlans(),
      await stores.planning.planEvents(),
      await laterPlansOf(stores),
    ),
  }
}

export interface NextWritten {
  /** the Issue's open entry; null after an undo, and when an undo found none */
  entry: NextEntry | null
  /** false: nothing changed */
  stored: boolean
  notice: string | null
}

const ENDED_WORDS: Record<Exclude<NextEnd, 'undone'>, string> = {
  closed: 'is closed',
  started: 'has started already',
  held: 'is held by a pause: factory queue set run or factory plan resume ends it',
}

/** Puts the Issue first, in the caller's transaction. An open entry stays as it is; an Issue that cannot start is refused. */
export async function putNext(
  stores: PlanningStores,
  input: { issue: IssueId; why: string; by: string; auto: boolean; now: Date },
): Promise<Result<NextWritten, PlanningError>> {
  const { now } = input
  const facts = await factsOf(stores, now)
  const open = facts.next.find((entry) => entry.issue === input.issue)
  const how = endedNow(input.issue, facts)
  if (how !== null && how !== 'undone') {
    const known =
      facts.issues.some((i) => i.id === input.issue) || (await stores.reads.statesOf([input.issue])).size > 0
    if (!known) return err({ kind: 'unknown_issue' as const, issue: input.issue })
    return err({
      kind: 'wrong_state' as const,
      issue: input.issue,
      detail: `Issue ${issueNumber(input.issue)} ${ENDED_WORDS[how]}`,
    })
  }
  if (open) return ok({ entry: open, stored: false, notice: null })
  const entry: NextEntry = { issue: input.issue, at: now, by: input.by, why: input.why, auto: input.auto }
  const oldest = facts.next.length >= NEXT_NOTICE_AT ? facts.next[0] : undefined
  await stores.capacity.openNext(entry)
  await stores.changes.insert({
    key: nextChangeKey(entry),
    at: now,
    what: `queue next: Issue ${issueNumber(entry.issue)}, ${entry.why}`,
    project: facts.issues.find((i) => i.id === entry.issue)?.project ?? null,
    issue: entry.issue,
    ref: null,
    by: entry.by,
    figure: '',
    limit: null,
    before: null,
    source: 'queue next',
    kind: 'order',
  })
  const notice = oldest
    ? `${facts.next.length + 1} Issues are next; the oldest is Issue ${issueNumber(oldest.issue)}: factory queue next --undo ${issueNumber(oldest.issue)}`
    : null
  return ok({ entry, stored: true, notice })
}

/** The verbs of `factory queue next`. */
export function queueNext(deps: PlanningDeps) {
  return {
    async list(): Promise<Result<NextEntry[], PortError>> {
      return deps.uow.run(async ({ capacity }) => ok(await capacity.nextEntries()))
    },

    /** Puts the Issue first. */
    async add(input: {
      issue: IssueId
      why: string
      by: string
    }): Promise<Result<NextWritten, PlanningError | PortError>> {
      return deps.uow.run<NextWritten, PlanningError>(async (stores) => {
        await stores.capacity.lock()
        return putNext(stores, { ...input, auto: false, now: deps.clock.now() })
      })
    },

    async undo(issue: IssueId): Promise<Result<NextWritten, PortError>> {
      return deps.uow.run(async (stores) => {
        await stores.capacity.lock()
        const ended = await endNext(stores, issue, 'undone', deps.clock.now())
        return ok({ entry: null, stored: ended !== null, notice: null })
      })
    },
  }
}

export type QueueNext = ReturnType<typeof queueNext>
