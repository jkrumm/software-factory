import type { PinBody, PinPort } from '../../domains/checkpoints/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok } from '../../kernel/result.ts'
import { type BoardInput, overviewBoard } from './pin-board.ts'
import { declareLoop, type LoopSpec, type LoopWiring, passLoop } from './runner.ts'

/**
 * The owner's phone shows the factory board as a pin (Iris, `GET /v1/pins/factory`). Every 5 minutes the board is read
 * from the same reads as `factory read overview` and, when its content changed, PUT under the key; an unchanged board sends
 * nothing. No model. Nothing runs while Iris is not set.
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
  overview: (surface: { redact: boolean }) => Promise<BoardInput>
  /** the Issues closed since `since` */
  doneSince: (since: Date, now: Date) => Promise<number>
  /** Iris's pins; null while Iris is not set */
  pins: PinPort | null
}

/** The start of the local day: the factory's "today" (the server runs on the owner's clock). */
function startOfDay(now: Date): Date {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  return day
}

export function pinLoop(wiring: LoopWiring, deps: PinDeps): LoopSpec {
  // the body last PUT: a failed PUT leaves it as it was, so the next pass tries again
  let lastPut: string | null = null
  return passLoop(wiring, {
    loop: PIN_LOOP,
    pass: async () => {
      if (!deps.pins) return ok<PinPassed>({ sent: false, problems: [], summary: 'iris is off' })
      const now = deps.clock.now()
      const read = await deps.overview({ redact: true })
      const board = overviewBoard(read, await deps.doneSince(startOfDay(now), now))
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
