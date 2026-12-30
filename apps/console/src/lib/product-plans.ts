import {
  NOW_WORDS,
  type PlanRoadmapDone,
  type PlanRoadmapEntry,
  type PlanRoadmapLater,
  type PlanRoadmapModel,
} from '@software-factory/contract'

// A product's Plans tab: its plans in their three kinds and the words of the head. Pure: components/product/plans draws them.

export interface ProductPlans {
  open: PlanRoadmapEntry[]
  paused: PlanRoadmapEntry[]
  done: PlanRoadmapDone[]
  later: PlanRoadmapLater[]
}

export function plansOfProduct(model: PlanRoadmapModel, product: string): ProductPlans {
  const own = model.entries.filter((entry) => entry.product === product && entry.phase !== 'done')
  const open = own.filter((entry) => entry.paused !== true)
  return {
    open: movingFirst(open, open),
    paused: own.filter((entry) => entry.paused === true),
    done: model.recent.filter((plan) => plan.product === product),
    later: model.later.filter((plan) => plan.product === product),
  }
}

const atWorkIn = (entry: PlanRoadmapEntry): number =>
  entry.steps.filter((step) => step.kind === 'at_work' || step.kind === 'stuck').length

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** 0: steps at work or stuck; 1: a step can start; 2: waits for a date or other work; 3: all built, only the read left. */
const groupOf = (entry: PlanRoadmapEntry): number => {
  if (atWorkIn(entry) > 0) return 0
  if (entry.built >= entry.buildTotal) return 3
  return entry.steps.some((step) => step.kind === 'can_start') ? 1 : 2
}

/** A product's open plans, the ones at work first; inside a group the order given stays. No entries yet: that order. */
export function movingFirst<T extends { plan: string }>(
  plans: readonly T[],
  entries: readonly PlanRoadmapEntry[] | undefined,
): T[] {
  const places = new Map(entries?.map((entry) => [entry.plan, { group: groupOf(entry), atWork: atWorkIn(entry) }]))
  return plans.toSorted((a, b) => {
    const one = places.get(a.plan)
    const other = places.get(b.plan)
    return (one?.group ?? 2) - (other?.group ?? 2) || (other?.atWork ?? 0) - (one?.atWork ?? 0)
  })
}

/** The sentence over the tab and the facts under it. */
export function plansHead({ open, paused, done }: ProductPlans): { sentence: string; facts: string[] } {
  const moving = open.filter((entry) => atWorkIn(entry) > 0)
  const unread = done.filter((plan) => plan.card.verdict === 'not_measured').length
  const sentence =
    open.length === 0
      ? paused.length > 0
        ? `No plan is open, ${plural(paused.length, 'plan')} paused by you`
        : 'No plan is open'
      : `${plural(open.length, 'plan')} ${open.length === 1 ? 'is' : 'are'} open, ${moving.length === 0 ? 'none moves' : moving.length === 1 ? 'one of them moves' : `${moving.length} of them move`}`
  return {
    sentence,
    facts: [
      ...(moving.length > 0
        ? [
            moving
              .map((entry) => `${entry.name} has ${plural(atWorkIn(entry), 'step')} ${NOW_WORDS.atWork.word}`)
              .join(', '),
          ]
        : []),
      ...(unread > 0 ? [`${unread} of ${done.length} finished ones were never read against their targets`] : []),
    ],
  }
}

/** What a finished plan came to against its targets: "6 of 7", else that not all was reached, else nothing to say. */
export function targetsWords({ card }: PlanRoadmapDone): string {
  const { figures, verdict } = card
  if (figures.length > 0) return `${figures.filter((figure) => figure.verdict === 'met').length} of ${figures.length}`
  return verdict === 'missed' ? 'Not all' : ''
}

/** What it brought, in the words of what it missed; empty where nothing is missed. */
export function broughtWords({ card }: PlanRoadmapDone): string {
  const missed = card.figures.filter((figure) => figure.verdict !== 'met').length
  if (missed > 0) return `${missed} missed`
  if (card.notReached.length > 0) return `${card.notReached.length} not reached`
  return card.verdict === 'missed' ? 'A target was missed' : ''
}
