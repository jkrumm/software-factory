import type { LoopSpec, LoopWiring } from './runner.ts'
import { declareLoop, passLoop } from './runner.ts'
import type { AsksPassed } from '../checkpoints-asks.ts'
import type { PortError, Result } from '../../kernel/result.ts'

/**
 * His phone's side of the line: every 15 seconds the asks follow the checkpoints (one answered, amended or settled in the
 * factory is taken back; an owner gate gets its question) and his answers come in, each pass holding the line open up to
 * 20 seconds for them (the long poll). Nothing runs while Iris is not set.
 */
export const ASKS_LOOP = declareLoop({ name: 'asks', fixedMs: 15_000 })

export const asksLoop = (wiring: LoopWiring, pass: () => Promise<Result<AsksPassed, PortError>>): LoopSpec =>
  passLoop(wiring, {
    loop: ASKS_LOOP,
    pass,
    active: (p) => p.placed + p.withdrawn + p.answered + p.applied > 0,
    problems: (p) => p.problems,
    summary: (p) =>
      `${p.placed} placed, ${p.withdrawn} taken back, ${p.answered} answered, ${p.closed} closed, ${p.applied} recorded, ${p.reported} reported`,
  })
