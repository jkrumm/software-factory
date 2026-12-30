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
  return {
    open: own.filter((entry) => entry.paused !== true),
    paused: own.filter((entry) => entry.paused === true),
    done: model.recent.filter((plan) => plan.product === product),
    later: model.later.filter((plan) => plan.product === product),
  }
}

const atWorkIn = (entry: PlanRoadmapEntry): number =>
  entry.steps.filter((step) => step.kind === 'at_work' || step.kind === 'stuck').length

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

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
