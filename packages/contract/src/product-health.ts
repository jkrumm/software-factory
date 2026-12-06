/**
 * The one rule that says what a product's plan says about itself (the board's word per product). It reads plain facts the
 * server builds from the rows and the switches, and no model judges it, so the Console, the CLI and the 07:00 letter agree.
 * First match wins, in the order of `healthOf`.
 */

export const PRODUCT_HEALTH = {
  pausedByOwner: {
    word: 'paused by you',
    tone: 'warn',
    meaning: "A switch or pause you set holds this product's plan, so nothing here moves until you lift it.",
  },
  blockedOnYou: {
    word: 'blocked on you',
    tone: 'warn',
    meaning: 'The row the most other rows wait behind waits for a decision, review or errand from you.',
  },
  runsDry: {
    word: 'runs dry',
    tone: 'none',
    meaning: 'The plan has less ready or running work than its horizon target, or nothing ready or running at all.',
  },
  onTrack: {
    word: 'on track',
    tone: 'none',
    meaning: 'Ready or running work covers the horizon target.',
  },
  noPlan: {
    word: 'no plan',
    tone: 'none',
    meaning: 'This product has a plan, and no row of it is open.',
  },
  upkeep: {
    word: 'upkeep',
    tone: 'none',
    meaning: 'This product has never had a plan; its Issues are upkeep.',
  },
} as const satisfies Record<string, { word: string; tone: 'warn' | 'none'; meaning: string }>

export type ProductHealthKind = keyof typeof PRODUCT_HEALTH

/** The horizon target in days: the supply a plan keeps ready at home, and away. */
export const HORIZON_TARGET_DAYS = { home: 2, away: 3 } as const

/** The top of the horizon bar, in days; a horizon past it is drawn at the top. */
export const HORIZON_SCALE_DAYS = 5

export interface ProductFacts {
  /** a switch or pause he set covers the product's plan */
  pausedByOwner: boolean
  /** the root of the most-held rows ends with you */
  rootEndsWithYou: boolean
  openRows: number
  /** open rows that are ready or in work */
  readyOrInWork: number
  /** null when the plan has no supply row to count */
  horizonDays: number | null
  targetDays: number
  /** a plan has existed, open or pruned */
  plannedEver: boolean
}

/** Days of supply: the supply rows over the planned ships a day, with a floor of one ship a day. */
export function horizonDaysOf(input: { supplyRows: number; plannedPerDay: number }): number | null {
  if (input.supplyRows <= 0) return null
  return input.supplyRows / Math.max(input.plannedPerDay, 1)
}

export function healthOf(facts: ProductFacts): ProductHealthKind {
  if (facts.pausedByOwner) return 'pausedByOwner'
  if (facts.rootEndsWithYou) return 'blockedOnYou'
  if (facts.openRows > 0) return openHealth(facts)
  return facts.plannedEver ? 'noPlan' : 'upkeep'
}

function openHealth(facts: ProductFacts): ProductHealthKind {
  const covered = facts.horizonDays !== null && facts.horizonDays >= facts.targetDays
  return covered && facts.readyOrInWork > 0 ? 'onTrack' : 'runsDry'
}
