import type { NeedsModel, PlanRoadmapModel, ReadOverview, RunwayModel } from '@software-factory/contract'
import type { PinBody, PinPort } from '../../domains/checkpoints/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok } from '../../kernel/result.ts'
import { factoryBoard } from './pin-board.ts'
import { declareLoop, type LoopSpec, type LoopWiring, passLoop } from './runner.ts'

/**
 * The owner's phone shows the factory board as a pin (Iris, `GET /v1/pins/factory`). Every 5 minutes the board is read
 * from the reads `factory read overview`, `needs`, `runway` and `plan-roadmap` give, all as the read token sees them, and, when
 * its content changed, PUT under the key; an unchanged board sends nothing. No model. Nothing runs while Iris is not set.
 */
export const PIN_LOOP = declareLoop({ name: 'pin', fixedMs: 5 * 60_000 })

/** The pin's key on Iris: one card for the factory. */
export const PIN_KEY = 'factory'

/** A card with no PUT for this long reads stale. An unchanged board sends nothing, so a board that stays quiet reads stale. */
const PIN_STALE_AFTER_S = 900

interface PinPassed {
  sent: boolean
  problems: string[]
  summary: string
}

export interface PinDeps {
  clock: Clock
  /** `read overview` as the read token sees it (work repos redacted): the board never carries a work repo's words */
  overview: (surface: { redact: boolean }) => Promise<ReadOverview>
  /** `read needs`, `read runway` and `read plan-roadmap` as of `now`: redacted, and a work repo is on the last two for no caller */
  needs: (now: Date) => Promise<NeedsModel>
  runway: (now: Date) => Promise<RunwayModel>
  roadmap: (now: Date) => Promise<PlanRoadmapModel>
  /** Iris's pins; null while Iris is not set */
  pins: PinPort | null
}

export function pinLoop(wiring: LoopWiring, deps: PinDeps): LoopSpec {
  // the body last PUT: a failed PUT leaves it as it was, so the next pass tries again
  let lastPut: string | null = null
  return passLoop(wiring, {
    loop: PIN_LOOP,
    pass: async () => {
      if (!deps.pins) return ok<PinPassed>({ sent: false, problems: [], summary: 'iris is off' })
      const now = deps.clock.now()
      const [overview, needs, runway, roadmap] = await Promise.all([
        deps.overview({ redact: true }),
        deps.needs(now),
        deps.runway(now),
        deps.roadmap(now),
      ])
      const board = factoryBoard({ now, overview, needs, runway, roadmap })
      const body: PinBody = {
        title: 'Factory',
        from: 'factory',
        summary: board.summary,
        tone: board.tone,
        content: board.content,
        staleAfter: PIN_STALE_AFTER_S,
      }
      const digest = JSON.stringify(body)
      if (digest === lastPut)
        return ok<PinPassed>({ sent: false, problems: [], summary: `unchanged: ${board.summary}` })
      const put = await deps.pins.put(PIN_KEY, body)
      if (!put.ok) {
        const problem = `the pin ${PIN_KEY} was not put: ${put.error.kind}: ${put.error.detail}`
        return ok<PinPassed>({ sent: false, problems: [problem], summary: 'pin not put' })
      }
      lastPut = digest
      return ok<PinPassed>({ sent: true, problems: [], summary: `pin ${PIN_KEY}: ${board.summary}` })
    },
    active: (p) => p.sent,
    problems: (p) => p.problems,
    summary: (p) => p.summary,
  })
}
