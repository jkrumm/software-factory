import { HOLD_FINDING_MS, hostHold, type HostStartFault } from '../../kernel/host-hold.ts'
import { LOCK_SAMPLES, LOCK_WAITERS_MIN, lockJam } from '../../kernel/host-lines.ts'
import {
  type CapacityMinute,
  type Finding,
  type HeartbeatFact,
  type HostMinute,
  type HungPass,
  type RegressionFact,
  type SelfwatchRow,
  subjectKeyOf,
  type WaitFact,
} from './selfwatch-model.ts'

/** A wait past its exit by this long with no event is overdue (`FACTORY_SELFWATCH_GRACE_MS` overrides). */
export const DEFAULT_WAIT_GRACE_MS = 10 * 60_000

/** The most evidence lines a signal carries, header and reproduce line included. */
const MAX_LINES = 8
const MAX_LISTED = 3

const short = (sha: string): string => sha.slice(0, 7)
const iso = (date: Date): string => date.toISOString()
const oneLine = (text: string, max = 160): string => text.replace(/\s+/g, ' ').trim().slice(0, max)

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
/**
 * An id in words, so the title reads the same in every pass whatever the digits (intake matches the finding by its kind and
 * subject, never by the title). A subject Issue's own title stays out of the title too: the title names the Issue by its
 * spelled id, the text carries its title.
 */
const spelled = (id: string): string =>
  id
    .replace(/\d/g, (digit) => ` ${DIGIT_WORDS[Number(digit)]} `)
    .replace(/\s+/g, ' ')
    .trim()

// ---- 3. wait_overdue ------------------------------------------------------------------------------------------------------

/**
 * The time a wait should have ended, by the predicates the planning pass wakes with (`wakeTimers`, `wakeDependents`): a
 * timer at its `until`, a dependency once every Issue it is after has closed (the last close). Null while one is still open.
 */
function waitExit(wait: WaitFact): Date | null {
  if (wait.reason === 'timer') return wait.until === null ? null : new Date(Date.parse(wait.until))
  if (wait.after.some((a) => a.closedAt === null)) return null
  const closes = wait.after.flatMap((a) => (a.closedAt ? [a.closedAt.getTime()] : []))
  return new Date(closes.length > 0 ? Math.max(...closes) : wait.sinceAt.getTime())
}

/** A wait whose exit is more than `graceMs` past, with the Issue still waiting: the event that ends it never came. */
export function waitFindings(waits: readonly WaitFact[], now: Date, graceMs: number): Finding[] {
  const found: Finding[] = []
  for (const wait of waits) {
    const exit = waitExit(wait)
    if (!exit || Number.isNaN(exit.getTime()) || exit.getTime() + graceMs >= now.getTime()) continue
    found.push({
      kind: 'wait_overdue',
      subject: `${wait.issue}:${wait.reason}`,
      title: `Self-watch: ${wait.reason} wait overdue for ${spelled(wait.issue)}`,
      facts: [
        `${wait.issue} (${oneLine(wait.title, 200)}) waits for a ${wait.reason}, since v${wait.since} (${iso(wait.sinceAt)})`,
        wait.reason === 'timer'
          ? `until: ${wait.until}`
          : `after: ${wait.after.map((a) => `${a.issue} closed ${a.closedAt ? iso(a.closedAt) : 'never'}`).join(', ')}`,
        `the wait should have ended at ${iso(exit)}`,
      ],
      context: [`Now: ${iso(now)}`, `Grace: ${Math.round(graceMs / 60_000)} min with no waking event`],
      reproduce: `factory issue show ${wait.issue}; factory loop list (planning)`,
    })
  }
  return found
}

// ---- 5. inert_regression --------------------------------------------------------------------------------------------------

/**
 * A regression whose ship touched only inert paths (documents, text, tests): the ship cannot be its cause. Only a ship
 * whose stored evidence names paths counts; no ship, no paths, or any path a deploy carries is no finding.
 */
export function inertRegressionFindings(
  regressions: readonly RegressionFact[],
  isInert: (path: string) => boolean,
): Finding[] {
  const found: Finding[] = []
  for (const regression of regressions) {
    const { ship } = regression
    if (!ship || ship.deploys || ship.paths.length === 0 || !ship.paths.every(isInert)) continue
    found.push({
      kind: 'inert_regression',
      subject: regression.issue,
      title: `Self-watch: regression of ${spelled(regression.issue)} after a ship of inert paths only`,
      facts: [
        `${regression.issue} (${oneLine(regression.title, 200)}) regressed: ${oneLine(regression.detail, 200)}`,
        `shipped commits: ${ship.commits.slice(0, MAX_LISTED).map(short).join(', ')}${ship.commits.length > MAX_LISTED ? ` and ${ship.commits.length - MAX_LISTED} more` : ''}`,
        `their paths, all inert: ${ship.paths.slice(0, MAX_LINES).join(', ')}`,
      ],
      context: [
        'No path of the ship is carried by a deploy, so the regression has another cause (a check, the host, master).',
      ],
      reproduce: `factory issue show ${regression.issue}; git show --stat <commit>`,
    })
  }
  return found
}

// ---- pass_hung ------------------------------------------------------------------------------------------------------------

/**
 * The server was ended by its watchdog over a pass that did not end (`app/loops/runner.ts`); a pass the drill's stall switch
 * held is no finding. One finding per loop: the
 * times are context, so a second hang of the loop is the same evidence. It holds for the life of the process that boot
 * started, so a failed filing is tried again.
 */
export function passHungFindings(hung: HungPass | null): Finding[] {
  if (!hung || hung.drill) return []
  return [
    {
      kind: 'pass_hung',
      subject: hung.loop,
      title: `Self-watch: a ${hung.loop} pass hung and the watchdog ended the server`,
      facts: [`a pass of the ${hung.loop} loop did not end within its hang limit, so the watchdog ended the process`],
      context: [`In flight since ${hung.since}`, `Ended at ${hung.at}`],
      reproduce: 'factory read health; grep watchdog ~/Library/Logs/software-factory.err.log',
    },
  ]
}

// ---- 6. heartbeat_stale ---------------------------------------------------------------------------------------------------

/**
 * `tick`: the leads' tick is a failure (`judgeTick`: its reasons start `no tick has succeeded` or `the last successful tick`);
 * `idle`: the dead-man (`judgeIdle`: its reason starts `no lead has started`): ready work waits and nothing starts or ships;
 * `database`: anything else `healthOf` reports.
 */
const heartbeatClass = (reason: string | null): 'tick' | 'idle' | 'database' => {
  if (reason === null) return 'database'
  if (reason.startsWith('no tick has succeeded') || reason.startsWith('the last successful tick')) return 'tick'
  return reason.startsWith('no lead has started') ? 'idle' : 'database'
}

const HEARTBEAT_TITLES = {
  tick: 'the leads tick has stopped',
  idle: 'ready work waits and nothing starts or ships',
  database: 'the database does not answer',
} as const

/** A database miss is read again this many times, `DATABASE_RECHECK_GAP_MS` apart, before it counts. */
export const DATABASE_RECHECKS = 2
export const DATABASE_RECHECK_GAP_MS = 5_000

/**
 * The heartbeat the self-watch judges. One `SELECT 1` that misses its limit while a restart or a test storm loads the
 * host is not a database that does not answer (a deploy at load 50 filed one, #827), so a database-class miss is read
 * again after a pause and counts only if every read misses. A tick problem is judged by its own age and is never reread.
 */
export async function confirmedHeartbeat(
  read: () => Promise<HeartbeatFact>,
  pause: (ms: number) => Promise<void>,
): Promise<HeartbeatFact> {
  let beat = await read()
  for (let again = 0; again < DATABASE_RECHECKS && !beat.ok && heartbeatClass(beat.reason) === 'database'; again++) {
    await pause(DATABASE_RECHECK_GAP_MS)
    beat = await read()
  }
  return beat
}

export function heartbeatFindings(heartbeat: HeartbeatFact, now: Date): Finding[] {
  if (heartbeat.ok) return []
  const kind = heartbeatClass(heartbeat.reason)
  return [
    {
      kind: 'heartbeat_stale',
      subject: kind,
      title: `Self-watch: the heartbeat is stale: ${HEARTBEAT_TITLES[kind]}`,
      // the class alone: the last tick's time moves with every restart and recovery, so it is never part of the evidence
      facts: [`heartbeat class: ${kind}`],
      context: [
        `tickAt: ${heartbeat.tickAt ?? 'never'}`,
        // the queue moves when this very signal is filed
        `queueMovedAt: ${heartbeat.queueMovedAt ?? 'never'}`,
        `Reason: ${oneLine(heartbeat.reason ?? 'none')}`,
        `Now: ${iso(now)}`,
      ],
      reproduce: 'curl the server GET /health; factory loop list',
    },
  ]
}

// ---- 7. swap_growth, 8. process_storm -------------------------------------------------------------------

/** A reading older than this is not the host as it is now: a host loop that stopped. */
export const FRESH_MS = 3 * 60_000

/** Swap use that rose over this many minute samples, never falling, is a swap that grows. */
export const SWAP_RISE_MINUTES = 15
/** The rise over those minutes, in points of swap use, below which a flat reading is noise; the largest three one-minute steps are not counted in it. */
const SWAP_MIN_RISE_PCT = 0.5
/** How many of the largest one-minute steps a swap burst may take out of the rise: a burst moves swap in two or three minutes, then holds. */
const SWAP_BURST_STEPS = 3
/** Two minute samples further apart than this are not consecutive: one skipped host tick under load does not break a run. */
export const MINUTE_GAP_MS = 150_000

/** The process count must stay over the cap this many samples in a row: one `top` reading can be a spike of a build. */
const STORM_SAMPLES = 3
/** The host's process count past which the host is in a process storm. It files a finding and gates no lead. */
export const DEFAULT_PROCESS_CAP = 2500

/** Whether the newest minute sample is recent enough to say what the host is doing now. */
export const hostSampleIsFresh = (minutes: readonly { at: Date }[], now: Date): boolean =>
  minutes.some((minute) => now.getTime() - minute.at.getTime() <= FRESH_MS)

/**
 * Swap use that did not fall and ended higher over the last 15 minutes in a row: 16 consecutive minute samples, every one
 * read, the newest not older than 3 minutes. Cleared at the first minute it falls or a reading is missing. The rise must be
 * 0.5 points without its largest three one-minute steps: a burst that moved swap once (3.4% to 6.1% in one minute, then 50 flat
 * minutes, 2026-11-18; 5.8% to 9.8% to 15.1% over two minutes, 2026-11-20) is a step, not growth, and a run that keeps
 * growing is judged on the rest of its rise.
 */
export function swapGrowthFindings(minutes: readonly HostMinute[], now: Date): Finding[] {
  const ordered = [...minutes].sort((a, b) => a.at.getTime() - b.at.getTime())
  const run: { at: Date; pct: number }[] = []
  for (const minute of ordered) {
    const previous = run[run.length - 1]
    const consecutive = previous !== undefined && minute.at.getTime() - previous.at.getTime() <= MINUTE_GAP_MS
    if (minute.swapUsedPct === null) {
      run.length = 0
      continue
    }
    if (previous !== undefined && (!consecutive || minute.swapUsedPct < previous.pct)) run.length = 0
    run.push({ at: minute.at, pct: minute.swapUsedPct })
  }
  const last = run[run.length - 1]
  if (!last || now.getTime() - last.at.getTime() > FRESH_MS || run.length < SWAP_RISE_MINUTES + 1) return []
  const start = run[run.length - 1 - SWAP_RISE_MINUTES]
  if (!start) return []
  const window = run.slice(-(SWAP_RISE_MINUTES + 1))
  const steps = window.slice(1).map((point, i) => point.pct - (window[i]?.pct ?? point.pct))
  const burst = steps
    .sort((a, b) => b - a)
    .slice(0, SWAP_BURST_STEPS)
    .reduce((sum, step) => sum + step, 0)
  if (last.pct - start.pct - burst < SWAP_MIN_RISE_PCT) return []
  return [
    {
      kind: 'swap_growth',
      subject: 'host',
      figure: Number(last.pct.toFixed(1)),
      title: 'Self-watch: swap use of the host has grown for fifteen minutes in a row',
      facts: [`swap use never fell and rose over ${SWAP_RISE_MINUTES} minute samples in a row`],
      context: [
        `From ${start.pct.toFixed(1)}% at ${iso(start.at)} to ${last.pct.toFixed(1)}% at ${iso(last.at)}`,
        `Now: ${iso(now)}`,
      ],
      reproduce: 'factory read host; factory read throughput (the host signals and the notable processes)',
    },
  ]
}

/** The host's process count over `cap` for the last 3 samples, the newest not older than 3 minutes. */
export function processStormFindings(minutes: readonly HostMinute[], cap: number, now: Date): Finding[] {
  const ordered = [...minutes].sort((a, b) => a.at.getTime() - b.at.getTime())
  const tail = ordered.slice(-STORM_SAMPLES)
  const last = tail[tail.length - 1]
  if (!last || tail.length < STORM_SAMPLES || now.getTime() - last.at.getTime() > FRESH_MS) return []
  if (!tail.every((minute) => minute.processes !== null && minute.processes > cap)) return []
  return [
    {
      kind: 'process_storm',
      subject: 'host',
      figure: last.processes ?? undefined,
      title: 'Self-watch: the process count of the host is over its cap',
      facts: [`the process count stayed over the cap of ${cap} for ${STORM_SAMPLES} samples in a row`],
      context: [`Now ${last.processes} processes at ${iso(last.at)}`, `Now: ${iso(now)}`],
      reproduce: 'factory read host; ps -A | wc -l',
    },
  ]
}

// ---- capacity_lock ----------------------------------------------------------------------------------------------------------

/** 3 or more connections waited on the capacity lock in 10 minute samples in a row (`lockJam`, the health line's rule). */
export function capacityLockFindings(minutes: readonly CapacityMinute[], now: Date): Finding[] {
  const jam = lockJam(
    minutes.map((minute) => ({ at: minute.at, waiters: minute.lockWaiters })),
    now,
  )
  if (!jam) return []
  return [
    {
      kind: 'capacity_lock',
      subject: 'host',
      figure: jam.waiters,
      title: 'Self-watch: connections stand in line for the capacity lock',
      facts: [
        `${LOCK_WAITERS_MIN} or more connections waited on the capacity lock in ${LOCK_SAMPLES} minute samples in a row`,
      ],
      context: [`${jam.waiters} waiting now, since ${iso(jam.since)}`, `Now: ${iso(now)}`],
      reproduce:
        'factory read health; the holders of pg_advisory_xact_lock(LOCKS.capacity) in pg_locks and pg_stat_activity',
    },
  ]
}

// ---- step_host_hold -----------------------------------------------------------------------------------------------------

/** A step host held for over `HOLD_FINDING_MS`: one finding per episode (`since` is the episode's). */
export function stepHostHoldFindings(faults: readonly HostStartFault[], now: Date): Finding[] {
  return [...new Set(faults.map((fault) => fault.host))].flatMap((host) => {
    const hold = hostHold(faults, host)
    if (hold === null || now.getTime() - hold.since.getTime() <= HOLD_FINDING_MS) return []
    return [
      {
        kind: 'step_host_hold' as const,
        subject: host,
        title: `Self-watch: step host ${host} starts no step and is held`,
        facts: [
          `runs on step host ${host} have ended before their step started since ${iso(hold.since)}, over ${HOLD_FINDING_MS / 60_000} minutes: somebody has to repair the host`,
        ],
        // the error stays in `capacity get`: an install's output may name what a filed Issue must not
        context: [`${hold.ends} runs so far`, `Now: ${iso(now)}`],
        reproduce: `factory capacity get --format json (slots.holds); run a step pinned there: FACTORY_SLOT_HOST=${host} make check-fast`,
      },
    ]
  })
}

// ---- the signal -----------------------------------------------------------------------------------------------------------

/** The evidence's identity: the facts and nothing that moves with the clock. */
export function evidenceHash(finding: Pick<Finding, 'facts'>): string {
  return new Bun.CryptoHasher('sha256').update(finding.facts.join('\n')).digest('hex').slice(0, 16)
}

/** The most lines of a capacity finding's evidence block (`overloadEvidence`) a signal carries: the test slot holds come last and are bounded by their characters. */
const MAX_EVIDENCE_LINES = 240

/**
 * A finding as a signal's text: what was seen, where, how to look again; at most `MAX_LINES` lines, and after them the
 * finding's evidence block when it has one (a capacity finding: the lead who takes the Issue has the host's state as it was).
 */
export function signalText(finding: Finding, repo: string, last: string | null = null): string {
  return [
    `Self-watch ${finding.kind} (${finding.subject}) on ${repo}`,
    ...(last === null ? [] : [last]),
    ...[...finding.facts, ...finding.context].slice(0, MAX_LINES - 2),
    `Reproduce: ${finding.reproduce}`,
    ...(finding.evidence ?? []).slice(0, MAX_EVIDENCE_LINES),
  ].join('\n')
}

// ---- the plan -------------------------------------------------------------------------------------------------------------

export interface FileAction {
  finding: Finding
  hash: string
  why: 'new' | 'reappeared' | 'changed'
  /** when this episode of the subject began: the old row's, or now */
  firstSeenAt: Date
}

export interface SelfwatchPlan {
  file: FileAction[]
  /** open rows whose evidence is unchanged: only `last_seen_at` moves */
  touch: string[]
  /** open rows whose condition no longer holds */
  clear: string[]
}

/**
 * Once per subject, amended while it stays open. A new or cleared subject is filed; an open one with the same evidence
 * only moves `last_seen_at`; one whose evidence changed is filed again under the same key (intake's finding path
 * amends the open Issue); an open row whose subject is absent is cleared. A kind or a subject key in `unread` was not
 * looked at in this pass: its rows are left as they are.
 */
export function planSelfwatch(
  findings: readonly Finding[],
  rows: readonly SelfwatchRow[],
  now: Date,
  unread: ReadonlySet<string> = new Set(),
): SelfwatchPlan {
  const byKey = new Map(rows.map((row) => [row.subjectKey, row]))
  const seen = new Set<string>()
  const plan: SelfwatchPlan = { file: [], touch: [], clear: [] }
  for (const finding of findings) {
    const subjectKey = subjectKeyOf(finding)
    if (seen.has(subjectKey)) continue
    seen.add(subjectKey)
    const hash = evidenceHash(finding)
    const row = byKey.get(subjectKey)
    if (!row) plan.file.push({ finding, hash, why: 'new', firstSeenAt: now })
    else if (row.clearedAt !== null) plan.file.push({ finding, hash, why: 'reappeared', firstSeenAt: now })
    else if (row.evidenceHash !== hash) plan.file.push({ finding, hash, why: 'changed', firstSeenAt: row.firstSeenAt })
    else plan.touch.push(subjectKey)
  }
  for (const row of rows) {
    const looked = !unread.has(row.kind) && !unread.has(row.subjectKey)
    if (row.clearedAt === null && !seen.has(row.subjectKey) && looked) plan.clear.push(row.subjectKey)
  }
  return plan
}
