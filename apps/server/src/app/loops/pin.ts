import type { NeedsModel, PlanRoadmapModel, ReadOverview, RunwayModel } from '@software-factory/contract'
import type { PinBody, PinPort } from '../../domains/checkpoints/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok } from '../../kernel/result.ts'
import { type FinishedInput, factoryBoard } from './pin-board.ts'
import { declareLoop, type LoopSpec, type LoopWiring, passLoop } from './runner.ts'

/** The loop's interval, in seconds. */
const PASS_S = 300

/**
 * The owner's phone shows the factory board as a pin (Iris, `GET /v1/pins/factory`). Every 5 minutes the board is read
 * from the reads `factory read overview`, `needs`, `runway` and `plan-roadmap` give and the Issues that closed shipped in the
 * last day, all as the read token sees them, and PUT under the key when its content changed or when the card on the phone is
 * about to read stale; a PUT replaces the card whole, so the pin is never deleted or emptied between two updates. No model.
 * Nothing runs while Iris is not set.
 */
export const PIN_LOOP = declareLoop({ name: 'pin', fixedMs: PASS_S * 1000 })

/** The pin's key on Iris: one card for the factory. */
export const PIN_KEY = 'factory'

/** A card with no PUT for this long reads stale. */
const PIN_STALE_AFTER_S = 900

/** An unchanged board is PUT again once this long has passed, so a quiet board never reads stale (one pass of margin). */
const PIN_REFRESH_AFTER_MS = (PIN_STALE_AFTER_S - PASS_S) * 1000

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
  /** the Issues closed shipped in the last 24 h, newest first; a work repo's carries `redacted` and no words */
  finished: (now: Date) => Promise<FinishedInput[]>
  /** Iris's pins; null while Iris is not set */
  pins: PinPort | null
}

export function pinLoop(wiring: LoopWiring, deps: PinDeps): LoopSpec {
  // the body last PUT and when: a failed PUT leaves them as they were, so the next pass tries again
  let lastPut: { digest: string; at: number } | null = null
  return passLoop(wiring, {
    loop: PIN_LOOP,
    pass: async () => {
      if (!deps.pins) return ok<PinPassed>({ sent: false, problems: [], summary: 'iris is off' })
      const now = deps.clock.now()
      const [overview, needs, runway, roadmap, finished] = await Promise.all([
        deps.overview({ redact: true }),
        deps.needs(now),
        deps.runway(now),
        deps.roadmap(now),
        deps.finished(now),
      ])
      const board = factoryBoard({ now, overview, needs, runway, roadmap, finished })
      const body: PinBody = {
        title: 'Factory',
        from: 'factory',
        summary: board.summary,
        tone: board.tone,
        content: board.content,
        staleAfter: PIN_STALE_AFTER_S,
      }
      const digest = JSON.stringify(body)
      if (digest === lastPut?.digest && now.getTime() - lastPut.at < PIN_REFRESH_AFTER_MS)
        return ok<PinPassed>({ sent: false, problems: [], summary: `unchanged: ${board.summary}` })
      const put = await deps.pins.put(PIN_KEY, body)
      if (!put.ok) {
        const problem = `the pin ${PIN_KEY} was not put: ${put.error.kind}: ${put.error.detail}`
        return ok<PinPassed>({ sent: false, problems: [problem], summary: 'pin not put' })
      }
      lastPut = { digest, at: now.getTime() }
      return ok<PinPassed>({ sent: true, problems: [], summary: `pin ${PIN_KEY}: ${board.summary}` })
    },
    active: (p) => p.sent,
    problems: (p) => p.problems,
    summary: (p) => p.summary,
  })
}
