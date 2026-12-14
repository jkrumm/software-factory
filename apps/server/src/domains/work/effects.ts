import type { IssueId } from '../../kernel/ids.ts'
import { type Key, key } from '../../kernel/keys.ts'

/**
 * What a transition asks the world to do, as data. The write path stores them in the outbox in the transition's
 * transaction; the outbox runner calls the port after the commit. A key is built from its parts, so a replay finds the
 * effect it already planned and the port finds the work it already did.
 */
export interface EffectPayloads {
  /** start the attempt's lead */
  start_lead: { attempt: number }
  /**
   * tell the lead what the Issue's events from version `from` to `version` say: a note while it works, or, when a wait
   * ends, every note recorded during the wait and the answer, verdict, wake or regression that ended it
   */
  note_lead: { attempt: number; from: number; version: number }
  /** begin the watch after a ship: its window, then verify */
  start_watch: { attempt: number; watch: number }
  /**
   * end the attempt: its terminals, transcripts, worktree and claim; `closed` marks the one a close plans, which also
   * cleans the Issue's branches
   */
  finalize: { attempt: number; closed?: 1; handover?: number; keep?: 1 }
}

export type EffectKind = keyof EffectPayloads
export const EFFECT_KINDS = ['start_lead', 'note_lead', 'start_watch', 'finalize'] as const satisfies EffectKind[]

export type Effect = { [K in EffectKind]: { kind: K; key: Key; payload: EffectPayloads[K] } }[EffectKind]
export type EffectOf<K extends EffectKind> = Extract<Effect, { kind: K }>

/** An effect that outlives a close; every other open effect of a closed Issue is cancelled. */
export const OUTLIVES_CLOSE: readonly EffectKind[] = ['finalize']

export const startLead = (issue: IssueId, attempt: number): Effect => ({
  kind: 'start_lead',
  key: key('start_lead', issue, attempt),
  payload: { attempt },
})

export const noteLead = (issue: IssueId, attempt: number, from: number, version: number): Effect => ({
  kind: 'note_lead',
  key: key('note_lead', issue, version),
  payload: { attempt, from, version },
})

export const startWatch = (issue: IssueId, attempt: number, watch: number): Effect => ({
  kind: 'start_watch',
  key: key('start_watch', issue, watch),
  payload: { attempt, watch },
})

/**
 * A restart's end of the attempt, with an Issue that stays open: one per attempt, so a second plan of the same attempt
 * is a no-op. It never cleans branches. `handover` is the version of the note that asked the leaving lead for its handover
 * (a move-up of the lead row, a landing handover): the finalize waits for the answer before it closes the terminal.
 * `keep`: the next attempt goes on in this one's worktree and branch, so neither is removed.
 */
export const finalize = (issue: IssueId, attempt: number, handover?: number, keep?: boolean): Effect => ({
  kind: 'finalize',
  key: key('finalize', issue, attempt),
  payload: { attempt, ...(handover === undefined ? {} : { handover }), ...(keep ? { keep: 1 as const } : {}) },
})

/**
 * A close's end of the attempt: one per attempt under its own key, so a restart's finalize of the same attempt, done
 * while the Issue was open, does not swallow it. It also cleans the Issue's branches.
 */
export const finalizeClosed = (issue: IssueId, attempt: number): Effect => ({
  kind: 'finalize',
  key: key('finalize', issue, attempt, 'closed'),
  payload: { attempt, closed: 1 },
})

/** How long the outbox waits before it runs a failed effect again: 30 s, doubling, at most 5 min. */
export function retryDelayMs(failures: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, failures - 1), 5 * 60_000)
}
