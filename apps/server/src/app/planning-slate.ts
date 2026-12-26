import {
  type PlanStatus,
  placements,
  planStatus,
  rankOrder,
  type RankTarget,
  slateOf,
} from '../domains/planning/slate.ts'

/** the plan list read takes the slate from here: `api/` reaches one domain at a time */
export { slateOf } from '../domains/planning/slate.ts'
import { replay } from '../domains/work/machine.ts'
import { isThreadActor, type OwnerActor, PAUSE_CLAIMS, type ThreadActor } from '../kernel/events.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { hisHold } from '../kernel/plan-status.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { recordIn } from './issues.ts'
import { laterPlansOf } from './plan-later.ts'
import type { PlanningDeps, PlanningStores } from './planning-deps.ts'

/**
 * The owner's verbs on the slate. Each appends to `plan_events` under the capacity lock, which `issue new --plan`,
 * `issue refile` and admission hold while they read a plan's status. A call that would change nothing appends nothing.
 */

export type SlateVerb = 'pause' | 'resume' | 'shelve' | 'close'

export type SlateError =
  | { kind: 'unknown_plan'; plan: string }
  | { kind: 'plan_closed'; detail: string }
  | { kind: 'ranked_beside_itself'; detail: string }
  /** the agent of a chat may not end or change a hold of the owner's without a later message of his */
  | { kind: 'his_hold'; detail: string }

export interface Slated {
  plan: string
  status: PlanStatus
  /** its place on the slate now (`slateOf`) */
  rank: number | null
  /** false when the plan stood so already: nothing was recorded */
  changed: boolean
  /** the unstarted Issues `close` cancelled */
  cancelled: IssueId[]
}

interface SlateInput {
  plan: string
  /** the owner's words: why */
  reason: string
  actor: OwnerActor | ThreadActor
  /** the owner's message the agent of a chat follows */
  his?: { n: number; at: Date } | null | undefined
}

const KIND_OF = { pause: 'paused', resume: 'resumed', shelve: 'shelved', close: 'closed' } as const
const STATUS_OF = { pause: 'paused', resume: 'active', shelve: 'shelved', close: 'closed' } as const

type Stores = Pick<PlanningStores, 'work' | 'planning' | 'capacity' | 'reads'>

/**
 * The plan's status, or unknown. A plan whose folder is gone is still known by its events for a status verb: its hold
 * outlives the folder, so `resume` and `close` must still reach it. `rank` takes a synced plan only.
 */
async function statusOf(
  stores: Stores,
  ids: readonly string[],
  plan: string,
  { gone = false } = {},
): Promise<Result<PlanStatus, SlateError>> {
  const events = await stores.planning.planEvents(plan)
  if (!ids.includes(plan) && !(gone && events.length > 0)) return err({ kind: 'unknown_plan', plan })
  return ok(planStatus(events))
}

const closed = (plan: string): SlateError => ({ kind: 'plan_closed', detail: `plan ${plan} is closed: that is final` })

async function answer(
  stores: Stores,
  ids: readonly string[],
  plan: string,
  done: { changed: boolean; cancelled?: IssueId[] },
): Promise<Slated> {
  const events = await stores.planning.planEvents()
  const entry = slateOf(ids, events, await laterPlansOf(stores)).find((e) => e.plan === plan)
  return {
    plan,
    status: entry?.status ?? planStatus(events.filter((e) => e.plan === plan)),
    rank: entry?.rank ?? null,
    changed: done.changed,
    cancelled: done.cancelled ?? [],
  }
}

export function rankPlan(
  deps: PlanningDeps,
  input: SlateInput & { to: RankTarget },
): Promise<Result<Slated, SlateError | PortError>> {
  return deps.uow.run<Slated, SlateError>(async (stores) => {
    await stores.capacity.lock()
    const ids = (await stores.planning.plans()).map((plan) => plan.id)
    const { to, plan } = input
    for (const id of to.kind === 'top' ? [plan] : [plan, to.other]) {
      const status = await statusOf(stores, ids, id)
      if (!status.ok) return status
      if (status.value === 'closed') return err(closed(id))
    }
    if (to.kind !== 'top' && to.other === plan) {
      return err({ kind: 'ranked_beside_itself', detail: `plan ${plan} cannot rank ${to.kind} itself` })
    }
    const moves = placements(rankOrder(await stores.planning.planEvents()), plan, to)
    for (const move of moves) {
      await stores.planning.appendPlanEvent({
        ...move,
        kind: 'ranked',
        actor: input.actor,
        reason: input.reason,
        at: deps.clock.now(),
      })
    }
    return ok(await answer(stores, ids, plan, { changed: moves.length > 0 }))
  })
}

export function setPlanStatus(
  deps: PlanningDeps,
  input: SlateInput & { verb: SlateVerb },
): Promise<Result<Slated, SlateError | PortError>> {
  return deps.uow.run<Slated, SlateError>(async (stores) => {
    await stores.capacity.lock()
    const { plan, verb } = input
    const ids = (await stores.planning.plans()).map((p) => p.id)
    const status = await statusOf(stores, ids, plan, { gone: true })
    if (!status.ok) return status
    if (status.value === 'closed' && verb !== 'close') return err(closed(plan))
    const agent = isThreadActor(input.actor)
    // the agent's words follow a message of his: a pause is then his order, and the stored reason says so
    const onHisWord = agent && input.his ? input.his : null
    const held = hisHold(await stores.planning.planEvents(plan))
    // a pause of his over one that is not yet his is stored: an agent may not end it
    const makesItHis = verb === 'pause' && held === null && (!agent || onHisWord !== null)
    if (status.value === STATUS_OF[verb] && !makesItHis) return ok(await answer(stores, ids, plan, { changed: false }))
    if (agent && held !== null && !(onHisWord && onHisWord.at > held.at)) {
      return err({
        kind: 'his_hold',
        detail: `plan ${plan} is ${status.value} on the owner's word: only a later message of his changes that; set FACTORY_MESSAGE to its number`,
      })
    }
    // only the server says a reason follows his message: an agent's own words never begin with that claim
    const own = agent ? input.reason.replace(PAUSE_CLAIMS, '') || 'no reason given' : input.reason
    const reason = onHisWord ? `message ${onHisWord.n}: ${input.reason}` : own
    await stores.planning.appendPlanEvent({
      plan,
      kind: KIND_OF[verb],
      above: null,
      actor: input.actor,
      reason,
      at: deps.clock.now(),
    })
    if (verb !== 'close') return ok(await answer(stores, ids, plan, { changed: true }))
    const cancelled = await cancelUnstarted(stores, deps, input)
    if (!cancelled.ok) return cancelled
    return ok(await answer(stores, ids, plan, { changed: true, cancelled: cancelled.value }))
  })
}

/** Cancels, as the factory, the plan's open Issues no lead has ever had (attempt 0); a started one runs on. */
async function cancelUnstarted(
  stores: Stores,
  deps: PlanningDeps,
  input: SlateInput,
): Promise<Result<IssueId[], SlateError>> {
  const cancelled: IssueId[] = []
  for (const [issue, plan] of await stores.planning.issuePlans()) {
    if (plan !== input.plan) continue
    const history = await stores.work.history(issue)
    if (!history || replay(issue, history).attempt > 0) continue
    const recorded = await recordIn(stores.work, deps, {
      issueId: issue,
      key: key('cancelled', issue, 'plan-close', input.plan),
      event: { kind: 'cancelled', payload: { reason: `plan ${input.plan} closed: ${input.reason}` }, actor: 'factory' },
    })
    // a throw rolls the whole close back: a plan is never closed with its Issues left behind
    if (!recorded.ok) throw new Error(`close could not cancel ${issue}: ${JSON.stringify(recorded.error)}`)
    if (recorded.value.result === 'applied') cancelled.push(issue)
  }
  return ok(cancelled)
}
