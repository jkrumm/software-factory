import { cleanText, type Filer, parseSeat, PLAN_SHIPPED_OUTCOMES, type ResolvedSeat } from '@software-factory/contract'
import { replacementOf } from '../domains/planning/chain.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import type { CollabActor } from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { changedFacts, currentSheet, type Sheet, sheetText, STEWARD_KEY } from '../kernel/sheet.ts'
import { ALERT_NOTICE, type NewIssueDeps, type NewIssueError, planRefusal } from './issue-new.ts'
import { fileIn, type IssueWriteError, recordIn } from './issues.ts'
import { supersedeIn } from './planning-chain.ts'
import type { PlanningError, PlanningStores } from './planning-deps.ts'
import { resolveSeat, type SeatRefused } from './seat.ts'

export interface RefileInput {
  issueId: IssueId
  title?: string | undefined
  /** the new lead's seat as the request gave it, unchecked; absent: the old Issue's */
  seat?: Record<string, unknown> | undefined
  reason?: string | undefined
  actor: CollabActor
  /** a repeated call files nothing again */
  call?: string | undefined
  filer?: Filer | undefined
}

export type RefileError =
  | SeatRefused
  | PlanningError
  | IssueWriteError
  | Extract<NewIssueError, { kind: 'plan_not_open' }>

export interface Refiled {
  issue: Issue
  /** false when the call was recorded before */
  filed: boolean
  /** how many Issues now need the new one */
  moved: number
  notice?: string
  seatNotice?: string
}

type History = NonNullable<Awaited<ReturnType<PlanningStores['work']['history']>>>

/** What the old Issue's `filed` event said that the Issue itself does not carry. */
function filedBy(history: History): {
  filer?: Filer
  loop?: string
  edges?: 'stated'
  lane?: string
  notBefore?: string
} {
  return history.find((event) => event.kind === 'filed')?.payload ?? {}
}

/**
 * The seat of the new Issue: the one asked for, else the old Issue's as it is stored. Either way only a seat with a
 * `why` starts above the lead row (`resolveSeat`).
 */
async function seatFor(
  deps: NewIssueDeps,
  asked: Record<string, unknown> | undefined,
  old: Issue['seat'],
): Promise<Result<{ seat?: ResolvedSeat; seatNotice?: string }, SeatRefused | PortError>> {
  if (asked !== undefined) {
    const parsed = parseSeat(asked)
    if (!parsed.ok) return err({ kind: 'seat_refused', field: parsed.field, detail: parsed.detail })
    const resolved = await resolveSeat(deps.roles, parsed.seat)
    if (!resolved.ok) return resolved
    const { seat, notice } = resolved.value
    return ok({ seat, ...(notice ? { seatNotice: notice } : {}) })
  }
  if (!old) return ok({})
  const { role: _, ...bare } = old
  const checked = await resolveSeat(deps.roles, bare)
  if (!checked.ok) return checked
  const { seat, notice } = checked.value
  // an old seat that stands is kept as it is, its role (which names the program) included
  return ok(notice ? { seat, seatNotice: notice } : { seat: old })
}

/**
 * The old Issue's facts on the new one: the note it was filed with, and what was amended since as an amend, so a plan
 * row's note stays the row's and the planning pass sends it only what the row changes later.
 */
async function carryFacts(
  stores: PlanningStores,
  deps: NewIssueDeps,
  input: { from: IssueId; to: IssueId; history: History; request: Key; actor: CollabActor; planRow: boolean },
): Promise<Result<void, IssueWriteError>> {
  const filed = currentSheet(input.history.filter((event) => event.kind !== 'amended'))
  const current = currentSheet(input.history)
  const own = (sheet: Sheet): Sheet =>
    current.bySteward ? { ...sheet, facts: sheet.facts.filter((fact) => fact.name !== STEWARD_KEY) } : sheet
  const first = own(filed.sheet)
  const versions: number[] = []
  if (sheetText(first)) {
    const noted = await recordIn(stores.work, deps, {
      issueId: input.to,
      key: key('request', input.request, 'note'),
      event: {
        kind: 'noted',
        payload: { text: sheetText(first), sheet: first },
        actor: input.planRow ? 'factory' : input.actor,
      },
    })
    if (!noted.ok) return noted
    versions.push(noted.value.issue.version)
  }
  const latest = own(current.sheet)
  if (!current.amended || sheetText(latest) === sheetText(first)) return ok(undefined)
  const amended = await recordIn(stores.work, deps, {
    issueId: input.to,
    key: key('request', input.request, 'amended'),
    event: {
      kind: 'amended',
      payload: {
        text: sheetText(latest),
        sheet: latest,
        changed: changedFacts(first, latest),
        ...(latest.body === first.body ? {} : { body: latest.body }),
        replaces: versions,
        reason: `carried over from Issue ${issueNumber(input.from)}`,
      },
      actor: input.actor,
    },
  })
  return amended.ok ? ok(undefined) : amended
}

/** Why the old Issue cannot be filed again, or null: it must be closed without shipping and never replaced. */
async function refusal(stores: PlanningStores, from: Issue): Promise<PlanningError | null> {
  const n = issueNumber(from.id)
  const wrong = (detail: string): PlanningError => ({ kind: 'wrong_state', issue: from.id, detail })
  if (from.state !== 'closed') {
    return wrong(`Issue ${n} is ${from.state}: only an Issue closed dropped or cancelled is filed again`)
  }
  const outcome = (await stores.reads.closuresOf([from.id])).get(from.id)?.outcome ?? from.outcome ?? 'closed'
  if (PLAN_SHIPPED_OUTCOMES.includes(outcome)) {
    return wrong(`Issue ${n} closed ${outcome}: it shipped; file new work with factory issue new`)
  }
  const by = replacementOf(await stores.planning.edges(), from.id)
  if (by === from.id) return null
  // what needed it, its plan row and its priority are the replacement's now: that one is filed again, if it is gone too
  const closure = (await stores.reads.closuresOf([by])).get(by)
  const gone = closure && !PLAN_SHIPPED_OUTCOMES.includes(closure.outcome)
  const again = gone ? `: factory issue refile ${issueNumber(by)}` : ''
  return wrong(`Issue ${n} is superseded by Issue ${issueNumber(by)} already${again}`)
}

/**
 * `issue refile`: a new Issue in one transaction with the old one's title, kind, facts, seat, lane, plan row, priority
 * and open edges, a `supersedes` edge to it, and every `needs` edge on it moved to the new one. What the old one carried
 * besides (its signals, its documents) stays on it; the new lead is told where.
 */
export async function refileIssue(
  deps: NewIssueDeps,
  input: RefileInput,
): Promise<Result<Refiled, RefileError | PortError>> {
  const from = input.issueId
  const request = key('request', 'refile', from, input.call ?? deps.ids.next('request'))
  const looked = await deps.uow.run(async ({ work }) => {
    const history = await work.history(from)
    return ok({ seat: history ? replay(from, history).seat : undefined, replayed: await work.eventByKey(request) })
  })
  if (!looked.ok) return looked
  // a replay reads no role table: the Issue is there whatever the table says
  const seated = looked.value.replayed ? ok({}) : await seatFor(deps, input.seat, looked.value.seat)
  if (!seated.ok) return seated
  const { seat, seatNotice }: { seat?: ResolvedSeat; seatNotice?: string } = seated.value

  return deps.uow.run<Refiled, RefileError>(async (stores) => {
    await stores.capacity.lock()
    const history = await stores.work.history(from)
    if (!history) return err({ kind: 'unknown_issue', issueId: from })
    const old = replay(from, history)
    const replayed = await stores.work.eventByKey(request)
    if (!replayed) {
      const refused = await refusal(stores, old)
      if (refused) return err(refused)
      // a closed plan takes no new Issue; a plan whose folder is gone does not hold a refile back
      const plan = old.plan ? await planRefusal(stores.planning, old.plan) : null
      if (plan?.kind === 'plan_not_open') return err(plan)
    }
    const was = filedBy(history)
    const planRow = was.filer?.plan
    // only a monitor or the owner stops a repo with an incident (`filedAs`)
    const lowered = old.kind === 'incident' && input.actor !== 'owner'
    const filer = { ...input.filer, ...(planRow ? { plan: planRow } : {}) }
    const edges = await stores.planning.edges()
    const open = edges.filter((edge) => edge.issue === from && !edge.satisfied)
    const notBefore =
      was.notBefore && Date.parse(was.notBefore) > deps.clock.now().getTime() ? was.notBefore : undefined
    const filed = await fileIn(stores.work, deps, {
      key: request,
      event: {
        kind: 'filed',
        payload: {
          repo: old.repo,
          title: (input.title && cleanText(input.title)) || old.title,
          // a new title names another change, so the old name goes with the old title
          ...(old.name && !input.title ? { name: old.name } : {}),
          kind: lowered ? 'bug' : old.kind,
          origin: lowered ? 'you' : old.origin,
          ...(seat ? { seat } : {}),
          ...(was.lane ? { lane: was.lane } : {}),
          ...(old.checkpoint ? { checkpoint: old.checkpoint } : {}),
          ...(open.length > 0 || was.edges ? { edges: 'stated' as const } : {}),
          ...(Object.keys(filer).length > 0 ? { filer } : {}),
          ...(notBefore ? { notBefore } : {}),
          ...(old.plan ? { plan: old.plan } : {}),
          ...(was.loop ? { loop: was.loop } : {}),
        },
        actor: input.actor,
      },
    })
    if (!filed.ok) return filed
    const issue = filed.value.issue
    if (filed.value.result === 'replayed') return ok({ issue, filed: false, moved: 0 })

    const at = deps.clock.now()
    // The new Issue has no dependents yet, so its copies close no cycle; a `needs` blocker that closed unshipped holds it too.
    for (const edge of open) {
      await stores.planning.addEdge({
        issue: issue.id,
        // a blocker that was filed again is needed in its replacement
        after: edge.kind === 'needs' ? replacementOf(edges, edge.after) : edge.after,
        key: '',
        at,
        kind: edge.kind ?? 'after',
        days: edge.days ?? null,
        source: 'verb',
        inferredBy: edge.inferredBy,
        actor: input.actor,
        reason: `carried over from Issue ${issueNumber(from)}`,
      })
    }
    const carried = await carryFacts(stores, deps, {
      from,
      to: issue.id,
      history,
      request,
      actor: input.actor,
      planRow: planRow !== undefined,
    })
    if (!carried.ok) return carried
    const noted = await recordIn(stores.work, deps, {
      issueId: issue.id,
      key: key('request', request, 'from'),
      event: {
        kind: 'noted',
        payload: {
          text: `Filed again from Issue ${issueNumber(from)}${input.reason ? `: ${input.reason}` : ''}\nWhat it carried besides these facts (signals, documents, its lead's reason): factory issue show ${issueNumber(from)}`,
        },
        actor: input.actor,
      },
    })
    if (!noted.ok) return noted
    await stores.planning.moveFiledRow({ from, to: issue.id, at })
    const prio = (await stores.planning.prios()).get(from)
    if (prio) {
      await stores.planning.recordPrio({
        key: key('request', request, 'prio'),
        issue: issue.id,
        value: prio,
        actor: input.actor,
        at,
      })
    }
    const moved = await supersedeIn(stores, deps, {
      issue: from,
      by: issue.id,
      actor: input.actor,
      reason: input.reason?.slice(0, 500),
      kinds: ['needs'],
    })
    if (!moved.ok) return moved
    return ok({
      issue: noted.value.issue,
      filed: true,
      moved: moved.value.moved,
      ...(lowered ? { notice: ALERT_NOTICE } : {}),
      ...(seatNotice ? { seatNotice } : {}),
    })
  })
}
