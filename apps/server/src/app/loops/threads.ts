import type { PortError, Result } from '../../kernel/result.ts'
import type { ThreadStep } from '../thread-sessions.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/**
 * The beat of the chats' runner; a stored message kicks a pass besides it. A pass leaves out the chats another one works
 * on, so each pass in flight holds a chat of its own (a start takes up to minutes) and no chat waits for another.
 */
export const THREADS_LOOP = declareLoop({ name: 'threads', fixedMs: 2_000, maxPasses: 64 })

export interface ThreadsLoopDeps {
  /** `threadWakes().tick`: stores what the plans and the rhythms of the chats say, before the pass serves it */
  wake(): Promise<Result<unknown, PortError>>
  /** `threadSessions().pass` */
  pass(): Promise<Result<ThreadStep[], PortError>>
}

export const threadsLoop = (wiring: LoopWiring, deps: ThreadsLoopDeps): LoopSpec =>
  passLoop(wiring, {
    loop: THREADS_LOOP,
    pass: async () => {
      const woken = await deps.wake()
      // a wake that failed holds no chat's messages back
      const served = await deps.pass()
      return woken.ok ? served : woken
    },
    active: (steps) => steps.some((step) => step.did === 'typed' || step.did === 'ended'),
    // an empty pass says nothing: another one may still work on the chat whose problem was said
    problems: (steps) =>
      steps.length === 0
        ? null
        : steps.flatMap((step) => (step.did === 'failed' ? [`chat ${step.thread}: ${step.why}`] : [])),
    summary: (steps) =>
      steps.map((step) => `chat ${step.thread} ${step.did === 'held' ? `held: ${step.why}` : step.did}`).join(', ') ||
      'no chat waits',
  })
