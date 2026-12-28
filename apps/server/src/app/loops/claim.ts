import { type CallLoop, type CallPlan, type CallPolicy, planCall } from '../../domains/planning/calls.ts'
import type { LoopStore } from './stores.ts'
import type { Key } from '../../kernel/keys.ts'

/**
 * What a loop does about one subject: the stored answer, a wait, or a call this pass now owns (`claimed`). `retaken`: an
 * earlier pass may have sent it already, so the caller passes it on as the call's `rejoin`.
 */
export type Claimed =
  | Exclude<CallPlan, { kind: 'claim' | 'retake' }>
  | { kind: 'claimed'; round: number; key: Key; retaken: boolean }

/**
 * Claim and commit: reads the rounds of the subject, plans from them alone, and when a new round is due stores its claim
 * (the table's unique round makes two passes claim it once). The call itself is made by the caller, with no transaction open.
 */
export async function claimRound(
  stores: { loops: LoopStore },
  input: {
    loop: CallLoop
    /** the Issue (steward, triage) or the repo (queue) the call is about */
    scope: string
    subject: string
    now: Date
    policy: CallPolicy
    keyFor(round: number): Key
  },
): Promise<Claimed> {
  const plan = planCall(await stores.loops.calls(input.loop, input.scope, input.subject), input.now, input.policy)
  if (plan.kind === 'retake') {
    const taken = await stores.loops.retakeCall(
      plan.row.key,
      input.now,
      new Date(input.now.getTime() + input.policy.leaseMs),
    )
    return taken
      ? { kind: 'claimed', round: plan.row.round, key: plan.row.key as Key, retaken: true }
      : { kind: 'in_flight' }
  }
  if (plan.kind !== 'claim') return plan
  const key = input.keyFor(plan.round)
  const won = await stores.loops.claimCall({
    key,
    loop: input.loop,
    scope: input.scope,
    subject: input.subject,
    round: plan.round,
    claimedAt: input.now,
    leaseUntil: new Date(input.now.getTime() + input.policy.leaseMs),
  })
  return won ? { kind: 'claimed', round: plan.round, key, retaken: false } : { kind: 'in_flight' }
}
