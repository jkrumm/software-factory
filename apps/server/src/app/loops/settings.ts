import * as z from 'zod'
import { parseEnv, type Environment } from '../../kernel/env.ts'
import { LOOP_NAMES, type LoopName } from '@software-factory/contract'
import { DEFAULT_WAIT_GRACE_MS } from '../../domains/improve/selfwatch.ts'
import { DEFAULT_STEWARD_RULES } from '../../domains/planning/stall.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { DECLARED_LOOPS } from './declared.ts'

/** For the composition root, which reaches into one domain only (`scripts/boundaries.ts`). */
export { DEFAULT_STEWARD_RULES }

const ms = z.coerce.number().int().min(0)

const Env = z.object({
  /** the interval of every loop with no setting and no fixed interval of its own (never more often than the least interval a loop declares); 0 turns off every loop without a setting (the scenarios drive them) */
  FACTORY_TICK_MS: ms.optional(),
  /** a loop's own interval, set where a scenario drives that loop; 0 is off */
  FACTORY_LOOP_LEADS_MS: ms.optional(),
  /** how often the planning loop runs */
  FACTORY_LOOP_PLANNING_MS: ms.optional(),
  /** how often the steward loop runs */
  FACTORY_LOOP_STEWARD_MS: ms.optional(),
  /** how often the triage loop runs */
  FACTORY_LOOP_TRIAGE_MS: ms.optional(),
  /** how often the hygiene loop runs */
  FACTORY_LOOP_HYGIENE_MS: ms.optional(),
  /** how often the selfwatch loop runs */
  FACTORY_LOOP_SELFWATCH_MS: ms.optional(),
  /** how often the ci-ledger loop runs */
  FACTORY_LOOP_CI_LEDGER_MS: ms.optional(),
  /** how often the host loop runs */
  FACTORY_LOOP_HOST_MS: ms.optional(),
  /** how often the throughput loop runs */
  FACTORY_LOOP_THROUGHPUT_MS: ms.optional(),
  /** how often the mark-crops loop runs */
  FACTORY_LOOP_MARK_CROPS_MS: ms.optional(),
  /** the `gh` config directory for work repos, whose account is not the owner's: their leads (as `GH_CONFIG_DIR`), the review poll, the `pr` gate and the `dependabot` probe */
  FACTORY_GH_CONFIG_DIR_WORK: z.string().trim().min(1).optional(),
  /** the script the desk pass pushes a MacBook command through; unset, the dotfiles' own copy */
  FACTORY_ASK_HUMAN_BIN: z.string().trim().min(1).optional(),
  /** the ssh alias of the MacBook, for the probe, the `in-use` look whose answers count as the owner's return, and the refusal of an Errand for a command the mini runs there itself; unset, none of the three */
  FACTORY_ASK_HUMAN_HOST: z.string().trim().min(1).optional(),
  /** the watchdog ends the process over a pass in flight this long (`kernel/pass-time.ts` says what counts), in a loop that states no limit of its own */
  FACTORY_PASS_HANG_MS: z.coerce.number().int().positive().optional(),
  /** a timer or dependency wait is overdue this long after its exit */
  FACTORY_SELFWATCH_GRACE_MS: ms.optional(),
  /** the age that makes the leads tick stale, in place of three intervals and a minute: a scenario's way to a stale heartbeat */
  FACTORY_HEARTBEAT_STALE_MS: ms.optional(),
  /** a project is swept again after this long */
  FACTORY_HYGIENE_EVERY_MS: ms.optional(),
  /** a failed hygiene judgment is asked again after this long */
  FACTORY_HYGIENE_RETRY_MS: ms.optional(),
  /** a stall younger than this is left to end by itself */
  FACTORY_STEWARD_MIN_STALL_MS: ms.optional(),
  /** how long the steward answers from a repo's last read main checkout; 0 reads it on every look */
  FACTORY_STEWARD_CHECKOUT_KEEP_MS: ms.optional(),
  /** a working Issue whose lead session has been quiet this long with nothing reported is nudged by the steward */
  FACTORY_STEWARD_IDLE_MS: ms.optional(),
  /** a working Issue whose lead ended its last turn with background work in flight (a subagent, a check) is nudged after this long: it waits, so this is later than the plain idle threshold */
  FACTORY_STEWARD_IDLE_BACKGROUND_MS: ms.optional(),
  /** an Issue still settling this long after it was filed is settled with no edges by the steward */
  FACTORY_SETTLE_TIMEOUT_MS: ms.optional(),
  /** a checkpoint in front of the owner this long is checked once more (and again after this long, once the Issue has a new event); 0 is off */
  FACTORY_CHECKPOINT_RECHECK_MS: ms.optional(),
})

export interface LoopSettings {
  /** the interval of each loop in ms; 0 is off */
  intervalMs: Record<LoopName, number>
  tickMs: number
  minStallMs: number
  checkoutKeepMs: number
  idleLeadMs: number
  idleBackgroundMs: number
  /** the steward's and triage's settle retry gap: each reads its entry in `WORKFLOWS` */
  retryMs: number
  triageRetryMs: number
  settleTimeoutMs: number
  blockedChecks: number
  /** a note refused for a claim this long while a claim would be granted to that lead is a stall */
  claimStallMs: number
  /** a checkpoint at the owner this long is looked at again; 0 is off */
  recheckAfterMs: number
  hygieneEveryMs: number
  hygieneDailyMs: number
  hygieneRetryMs: number
  selfwatchGraceMs: number
  passHangMs: number
  heartbeatStaleMs: number | null
  reaperGraceMs: number
  /** the `gh` config directory for work repos, null when none is set */
  ghConfigDirWork: string | null
  /** the ask-human script's path, null for the dotfiles' own copy */
  askHumanBin: string | null
  askHumanHost: string | null
}

const DEFAULT_TICK_MS = 10_000

/** A pass in flight this long (`countedMs`) is hung: the watchdog ends the process. */
const DEFAULT_PASS_HANG_MS = 20 * 60_000

/** A checkpoint in front of the owner this long is checked once more. */
const DEFAULT_RECHECK_MS = 6 * 3_600_000

/** A closed attempt's processes are left this long before they are ended. */
const REAPER_GRACE_MS = 5 * 60_000

/**
 * Each loop's cadence is read from its declaration (`declared.ts`): a loop with a `fixedMs` runs on it whatever the tick is;
 * one with only a `leastMs` runs on the tick but never more often. A loop that states neither runs on the tick. A tick of 0
 * turns every loop off, the scenarios' way to drive them by hand.
 */
const CADENCE = new Map(DECLARED_LOOPS.map((loop) => [loop.name, loop]))

/** The loops' settings: one interval per declared loop, `FACTORY_TICK_MS` the default. Throws one message naming every bad key. */
export function loadLoopSettings(env: Environment): LoopSettings {
  const e = parseEnv(Env, env)
  const tickMs = e.FACTORY_TICK_MS ?? DEFAULT_TICK_MS
  const own: Partial<Record<LoopName, number | undefined>> = {
    leads: e.FACTORY_LOOP_LEADS_MS,
    planning: e.FACTORY_LOOP_PLANNING_MS,
    steward: e.FACTORY_LOOP_STEWARD_MS,
    triage: e.FACTORY_LOOP_TRIAGE_MS,
    hygiene: e.FACTORY_LOOP_HYGIENE_MS,
    selfwatch: e.FACTORY_LOOP_SELFWATCH_MS,
    'ci-ledger': e.FACTORY_LOOP_CI_LEDGER_MS,
    host: e.FACTORY_LOOP_HOST_MS,
    throughput: e.FACTORY_LOOP_THROUGHPUT_MS,
    'mark-crops': e.FACTORY_LOOP_MARK_CROPS_MS,
  }
  const intervalOf = (name: LoopName): number => {
    const set = own[name]
    if (set !== undefined) return set
    if (tickMs === 0) return 0
    const cadence = CADENCE.get(name)
    return cadence?.fixedMs ?? Math.max(tickMs, cadence?.leastMs ?? 0)
  }
  return {
    intervalMs: Object.fromEntries(LOOP_NAMES.map((name) => [name, intervalOf(name)])) as Record<LoopName, number>,
    tickMs,
    minStallMs: e.FACTORY_STEWARD_MIN_STALL_MS ?? 2 * 60_000,
    checkoutKeepMs: e.FACTORY_STEWARD_CHECKOUT_KEEP_MS ?? 60_000,
    idleLeadMs: e.FACTORY_STEWARD_IDLE_MS ?? DEFAULT_STEWARD_RULES.idleLeadMs,
    idleBackgroundMs: e.FACTORY_STEWARD_IDLE_BACKGROUND_MS ?? DEFAULT_STEWARD_RULES.idleBackgroundMs,
    retryMs: WORKFLOWS.steward.retry.backoffMs,
    triageRetryMs: WORKFLOWS.settle.retry.backoffMs,
    settleTimeoutMs: e.FACTORY_SETTLE_TIMEOUT_MS ?? 15 * 60_000,
    blockedChecks: 6,
    claimStallMs: 15 * 60_000,
    recheckAfterMs: e.FACTORY_CHECKPOINT_RECHECK_MS ?? DEFAULT_RECHECK_MS,
    hygieneEveryMs: e.FACTORY_HYGIENE_EVERY_MS ?? 7 * 24 * 3_600_000,
    hygieneDailyMs: 24 * 3_600_000,
    hygieneRetryMs: e.FACTORY_HYGIENE_RETRY_MS ?? WORKFLOWS.hygiene.retry.backoffMs,
    selfwatchGraceMs: e.FACTORY_SELFWATCH_GRACE_MS ?? DEFAULT_WAIT_GRACE_MS,
    passHangMs: e.FACTORY_PASS_HANG_MS ?? DEFAULT_PASS_HANG_MS,
    heartbeatStaleMs: e.FACTORY_HEARTBEAT_STALE_MS ?? null,
    reaperGraceMs: REAPER_GRACE_MS,
    ghConfigDirWork: e.FACTORY_GH_CONFIG_DIR_WORK ?? null,
    askHumanBin: e.FACTORY_ASK_HUMAN_BIN ?? null,
    askHumanHost: e.FACTORY_ASK_HUMAN_HOST ?? null,
  }
}
