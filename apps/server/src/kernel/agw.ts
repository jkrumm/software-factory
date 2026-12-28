import type { Key } from './keys.ts'
import type { PortError, Result } from './result.ts'
import type { WorkflowAnswer, WorkflowName, WorkflowRequest } from './workflows.ts'

/**
 * The factory's one way to ask a judgment of agw (`docs/architecture.md` §Loops and agw). The factory never calls a model;
 * a workflow does. An agent run takes as long as it takes: there is no wall-clock ceiling, only an idle watchdog
 * (`AGW_IDLE_MS`). Never called inside a transaction.
 */
/** What a call of `WORKFLOWS[name]` returns. `joined`: the answer is an earlier run's, to an input other than the one sent (`rejoin`). */
export type AgwResult<N extends WorkflowName> =
  | { ok: true; value: WorkflowAnswer<N>; joined?: true }
  | Extract<Result<never, PortError>, { ok: false }>

export interface AgwCallOptions {
  /**
   * The key may name a run already started from another input: a call taken up again after a restart, or a key that holds
   * for a time window. That run is then waited for and its answer returned with `joined`. Without it the refusal is a failure.
   */
  rejoin?: boolean
}

export interface AgwPort {
  /**
   * Runs the workflow of `WORKFLOWS[name]`. A key is one run: the same key with the same input finds the run it started,
   * and with another input agw refuses it, unless the caller says `rejoin`.
   */
  run<N extends WorkflowName>(
    name: N,
    request: WorkflowRequest<N>,
    key: Key,
    options?: AgwCallOptions,
  ): Promise<AgwResult<N>>
}

/**
 * The idle watchdog of an agw call (`rules/agent-limits.md`): the `agw` process it waits on prints nothing and does not
 * exit for this long. `agw` itself ends a pending wait every 110 s with an envelope, so a healthy run, however long, keeps
 * resetting it; only a wedged process is ended. A call that keeps answering runs as long as the work takes.
 */
export const AGW_IDLE_MS = 10 * 60_000

/**
 * How long a claimed agw call is left before another pass may take the claim over. It is a lease, not a limit on the run:
 * a retaken call carries the same idempotency key and says `rejoin`, because its input is built anew (the time, the checkout
 * paths, the case file): a run agw already started is joined, never doubled, and one it never started starts now.
 */
export const AGW_CALL_LEASE_MS = 35 * 60_000
