import * as z from 'zod'
import { IssueRef } from './planning.ts'
import { WaitTime } from './wait-cause.ts'
import { dayWords } from './when.ts'

/** The docker platforms a step host builds and runs a step's image for. */
export const STEP_PLATFORMS = ['linux/amd64', 'linux/arm64'] as const
export type StepPlatform = (typeof STEP_PLATFORMS)[number]

/** Why a queued Issue stays queued. The word is "stays queued"; "hold" is retired. */
export const QUEUE_REASONS = [
  'chain',
  'line',
  'finalizing',
  'date',
  'gate',
  'plan_paused',
  'plan_later',
  'unknown_project',
  'drain',
  'doctor',
  'boot',
  'load',
  'memory',
  'disk',
  'tests',
  'lane',
  'claim',
  'window',
  'aim',
] as const

/**
 * Kinds no admission answers any more. Stored queue intervals and old events carry them: a live list never holds one, and
 * only a reader of history names one (`test/history-kinds.test.ts`).
 */
export const SHELVED_HISTORY_KIND = 'plan_shelved'
export const HISTORY_QUEUE_KINDS = ['spec', 'cap', SHELVED_HISTORY_KIND] as const
export const STORED_QUEUE_KINDS = [...QUEUE_REASONS, ...HISTORY_QUEUE_KINDS] as const
export type StoredQueueKind = (typeof STORED_QUEUE_KINDS)[number]

/** The stored kinds of a plan held by its owner's word, the history one included: a fold of intervals leaves them out. */
export const OWNER_PLAN_KINDS = ['plan_paused', SHELVED_HISTORY_KIND, 'plan_later'] as const

/** What each queue reason means, for the generated table of `docs/language.md`: a `Record` over every stored kind, so a new one fails `tsc` until it has its line. */
export const QUEUE_REASON_MEANS: Record<StoredQueueKind, string> = {
  chain: 'an Issue it is after has not closed yet',
  line: "the repo's line is stopped by an incident that is still red: only its fix is admitted",
  finalizing: 'the previous attempt is still being finalized',
  spec: 'history: a Spec filed with the Issue waited for the owner; no admission answers it any more',
  date: 'filed with a date still ahead (`issue new --not-before`): the clock ends it, nobody acts; with a question to the owner open beside it, only his answer does',
  gate: 'a gate outside the chain is open: a date, a release or a pull request, which the planning pass reads, or a question to the owner, which ends with his answer (`factory gate answer`) or its default',
  plan_paused: 'its plan is paused (`factory plan pause`): `plan resume` ends it',
  plan_shelved: 'history: its plan held the old status before later; such a hold is a pause now',
  plan_later: 'its plan is later: `factory plan promote` ends it',
  unknown_project: 'no project describes its repo',
  drain: 'the queue or its project is draining; an incident passes a project drain, only a security fix a pause',
  doctor: "the project's `doctor` is red: this host cannot run it yet",
  boot: 'the host has just started and is not yet read',
  load: 'the host load is over its ceiling',
  memory: 'the host is short of memory: swapouts or swap in use are over their ceiling',
  disk: "the repo's worktree, build output included, is learned to take more than the free disk less the headroom",
  tests:
    'the test line is long: more steps wait for a slot than run, for longer than a step takes (not for a repo whose tests run on another host that is free)',
  lane: "the repo's lane (a resource in `lanes:`) has its leads running",
  claim: 'the repo has all the places its `leads:` or, below it, its places count allows',
  window: "every account's 5-hour or weekly window is used up until its reset",
  cap: 'history: only intervals stored before 2026-12-01 carry it',
  aim: 'as many leads run as the lead aim allows by the test line, the load, memory and the test slots (four more for a repo whose tests run on another host that is free; a lead that ended its turn or whose land waits, and runs no step, is not counted), or two just started (its pace)',
}

export const QueueReason = z.object({
  kind: z.enum(QUEUE_REASONS),
  /** names the reason and its numbers: "the host is short of memory: swapouts 3100 MiB/300s (ceiling 2048), …" */
  message: z.string(),
  /** when a reading says the reason may end */
  opensAt: z.string().nullable(),
  /** what a wait for a time waits for, as fields, for the client's own sentence; absent: `message` is all there is */
  cause: WaitTime.optional(),
})

/** One queued Issue in queue order. */
export const QueueEntry = z
  .object({
    issue: IssueRef,
    repo: z.string(),
    project: z.string().nullable(),
    kind: z.string(),
    /** the owner's `prio`; 0 when none */
    prio: z.number().int(),
    /** the owner's priority of its project; 0 when none (an older server sends none) */
    projectPrio: z.number().int().default(0),
    /** true when the project priorities put it in another place, ahead or behind, than it would have with every project at 0 */
    byProjectPrio: z.boolean().default(false),
    /** the landings waiting in its repo's merge line, when they put it later than it would stand; absent: they moved nothing */
    lineWaiting: z.number().int().optional(),
    /** null: nothing keeps it out, it is admitted when it is its turn */
    reason: QueueReason.nullable(),
    /** every admission rule that holds it, `reason` first; absent when none was asked (nothing holds it, or the chain, a date or a plan does) */
    reasons: z.array(QueueReason).optional(),
    /** the account it would run on, when nothing keeps it out */
    account: z.string().nullable(),
  })
  .meta({ id: 'QueueEntry' })

export const QueueOrder = z
  .object({ queue: z.array(QueueEntry), notes: z.array(z.string()) })
  .meta({ id: 'QueueOrder' })

export const AdmitAnswer = z
  .object({
    admitted: z.array(z.object({ issue: IssueRef, attempt: z.number().int(), account: z.string(), repo: z.string() })),
    queue: z.array(QueueEntry),
    notes: z.array(z.string()),
  })
  .meta({ id: 'AdmitAnswer' })
export type AdmitAnswer = z.infer<typeof AdmitAnswer>

export const AccountView = z.object({
  account: z.string(),
  enabled: z.boolean(),
  authOk: z.boolean(),
  fiveHourUsed: z.number().nullable(),
  weeklyUsed: z.number().nullable(),
  fiveHourResetsAt: z.string().nullable(),
  weeklyResetsAt: z.string().nullable(),
  exhaustedUntil: z.string().nullable(),
  sampledAt: z.string().nullable(),
  readAt: z.string(),
  /** false once its usage sample is older than 30 minutes, or there is none: it admits nothing */
  fresh: z.boolean(),
  /** whether it takes a new lead now, and if not why */
  open: z.boolean(),
  why: z.string().nullable(),
  opensAt: z.string().nullable(),
  /** 1-based place in the order new leads are given accounts; null: not ranked, or the rank is stale */
  rank: z.number().int().nullable(),
  rankReason: z.string().nullable(),
  /** the leads that hold a claim on the account now */
  leads: z.number().int(),
})

export type AccountView = z.infer<typeof AccountView>

/** The longest reason a switch takes. */
export const QUEUE_REASON_MAX = 500

/**
 * Who last set one scope's switch, when, why and until when; `setBy` null: set before the factory recorded it. `until`
 * null: no end was given. `lapsed`: a drain whose `until` has passed; it holds nothing and `state` says `run`.
 */
export const QueueSwitch = z
  .object({
    state: z.enum(['run', 'drain']),
    setAt: z.string(),
    setBy: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
    reason: z.string().nullable(),
    until: z.string().nullable().default(null),
    lapsed: z.boolean().default(false),
    /** the owner paused the product: a drain with no end that starts nothing but security fixes, incidents too */
    paused: z.boolean().default(false),
  })
  .meta({ id: 'QueueSwitch' })
export type QueueSwitch = z.infer<typeof QueueSwitch>

/**
 * A switch in words, wherever one is shown: "since <date>, set by <who>, until <date>: <reason>". The dates are days in words;
 * the end is left out when none was given and says `(passed)` once it has. A reason's own closing punctuation goes, so a
 * sentence can run on.
 */
export const queueSwitchWords = ({
  setAt,
  setBy,
  reason,
  until,
  lapsed,
}: Pick<QueueSwitch, 'setAt' | 'setBy' | 'reason'> & Partial<Pick<QueueSwitch, 'until' | 'lapsed'>>): string => {
  const who = setBy ? `set by the ${setBy}` : 'setter not recorded'
  const end = until ? `, until ${dayWords(until)}${lapsed ? ' (passed)' : ''}` : ''
  return `since ${dayWords(setAt)}, ${who}${end}: ${reason?.replace(/[\s.;]+$/, '') || 'no reason given'}`
}

/** Whether a stored drain's end has passed at `now`: it holds nothing, and nothing is written for that. */
export const drainLapsed = (row: { state: 'run' | 'drain'; until: Date | null }, now: Date): boolean =>
  row.state === 'drain' && row.until !== null && row.until.getTime() <= now.getTime()

/** Whether a stored switch is a pause: `paused` counts only on a drain with no end. */
export const isPaused = (row: { state: 'run' | 'drain'; until: Date | null; paused: boolean }): boolean =>
  row.paused && row.state === 'drain' && row.until === null

const PAUSED_BY = {
  owner: 'the owner',
  orchestrator: 'the orchestrator',
  'owner:hermes': 'the owner through Hermes',
} as const

/** A pause in words, the same on the Pulse, in the letter and in a queue reason; `waiting` adds the count of work held. */
export const pauseWords = (input: {
  project: string
  since: string
  by: keyof typeof PAUSED_BY | null
  waiting?: number
}): string => {
  const { project, since, by, waiting } = input
  const count = waiting === undefined ? '' : ` ${waiting} ${waiting === 1 ? 'Issue waits' : 'Issues wait'}.`
  return `${project} is paused since ${dayWords(since)}, by ${by ? PAUSED_BY[by] : 'nobody recorded'}. Nothing starts there but security fixes.${count}`
}

export const QueueStatesView = z
  .object({
    global: z.enum(['run', 'drain']),
    projects: z.record(z.string(), z.enum(['run', 'drain'])),
    /** the owner's priority per project: the order of projects among Issues of one plan rank and priority; higher starts first */
    prios: z.record(z.string(), z.number().int()).default({}),
    /** per scope somebody set: its state, when, by whom and why. `queue` is the whole queue's; absent or null: never set */
    switches: z
      .object({ queue: QueueSwitch.nullable(), projects: z.record(z.string(), QueueSwitch) })
      .default({ queue: null, projects: {} }),
    /**
     * the quiet window set and not over: from `closedFrom` nothing new starts, from `from` to `until` only one lead of
     * `project` runs. `from` is the real opening once it opened early (before that the latest one), `until` the expected
     * end, `endedAt` set when it ended by itself
     */
    quiet: z
      .object({
        project: z.string(),
        from: z.string(),
        until: z.string(),
        closedFrom: z.string(),
        askedFrom: z.string().optional(),
        endedAt: z.string().nullable().optional(),
        setBy: z.string(),
        reason: z.string().nullable(),
      })
      .nullable()
      .optional(),
    /** one line the answer of a set carries when the switch has no reason or no end; null otherwise */
    notice: z.string().nullable().optional(),
  })
  .meta({ id: 'QueueStatesView' })
export type QueueStatesView = z.infer<typeof QueueStatesView>

export const QueueSetBody = z
  .object({
    /** a project name; absent: the whole queue */
    project: z.string().min(1).nullable().default(null),
    state: z.enum(['run', 'drain']),
    /** why, shown wherever the switch is; absent or blank: "no reason given" */
    reason: z.string().max(QUEUE_REASON_MAX).nullable().default(null),
    /** when a drain ends: an ISO time after now and at most a year ahead; absent: no end, only `run` ends it */
    until: z.string().max(40).nullable().default(null),
    /** with a drain of one project and no end: the product is paused and starts nothing but security fixes */
    paused: z.boolean().default(false),
  })
  .meta({ id: 'QueueSetBody' })

export const QueueQuietBody = z
  .object({
    /** the one project that runs in the window; absent with `off` */
    project: z.string().min(1).nullable().default(null),
    /** when the window starts at the latest: `now`, or an ISO time up to 30 days ahead */
    at: z.string().max(40).nullable().default(null),
    /** its length in minutes, 5 to 720 */
    minutes: z.number().int().min(5).max(720).nullable().default(null),
    reason: z.string().max(QUEUE_REASON_MAX).nullable().default(null),
    /** clears the window */
    off: z.boolean().default(false),
  })
  .meta({ id: 'QueueQuietBody' })

export const QueuePrioBody = z
  .object({
    project: z.string().min(1),
    /** -1000 to 1000, an Issue's range; 0 is none */
    prio: z.number().int().min(-1000).max(1000),
  })
  .meta({ id: 'QueuePrioBody' })

export const CapacityView = z
  .object({
    accounts: z.array(AccountView),
    host: z.object({
      load: z.number().nullable(),
      loadCeiling: z.number(),
      memory: z.object({ swapoutMbPer300s: z.number(), swapUsedPct: z.number() }).nullable(),
      memoryCeilings: z.object({ swapoutMbPer300s: z.number(), swapUsedPct: z.number() }),
      notes: z.array(z.string()),
    }),
    /** who holds a claim in which repo, on which account */
    claims: z.array(
      z.object({
        issue: IssueRef,
        repo: z.string(),
        account: z.string().nullable(),
        urgent: z.boolean(),
        takenAt: z.string(),
      }),
    ),
    /** the picker's order of accounts for new leads (`claude-account rank`); null: none read yet */
    rank: z
      .object({
        lane: z.string(),
        at: z.string(),
        readAt: z.string(),
        /** false once the newest usage sample behind it is older than 30 minutes, or there is none: no reading admits */
        fresh: z.boolean(),
        order: z.array(z.object({ account: z.string(), reason: z.string(), weight: z.number().nullable() })),
      })
      .nullable(),
    queue: QueueStatesView,
    slots: z.object({
      total: z.number().int(),
      held: z.array(
        z.object({
          slot: z.number().int(),
          name: z.string(),
          grantedAt: z.string(),
          /** where it runs: `mini` or a step host's name; absent from an older server (the mini) */
          host: z.string().optional(),
        }),
      ),
      waiting: z.array(z.string()),
      lines: z.array(z.string()),
      /** the step hosts held after runs that ended before their step started; absent from an older server */
      holds: z
        .array(
          z.object({
            host: z.string(),
            /** when the hold began: the same for the whole episode */
            since: z.string(),
            /** no step before this; after it, one at a time on trial */
            until: z.string(),
            ends: z.number().int(),
            error: z.string(),
            reason: z.string(),
          }),
        )
        .default([]),
    }),
  })
  .meta({ id: 'CapacityView' })

export const RefreshAnswer = z.object({ accounts: z.array(AccountView) }).meta({ id: 'RefreshAnswer' })

/** The default run limit of a test-slot command: 30 minutes. */
export const DEFAULT_SLOT_RUN_MS = 30 * 60_000

/** A host a step runs on: `mini`, or the name of a step host of `FACTORY_STEP_HOSTS` (docs/architecture.md "Steps off the mini"). */
export const StepHost = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
export type StepHost = z.infer<typeof StepHost>

/** The most hosts a caller can name as failed. */
const MAX_FAILED_HOSTS = 32

/** The docker volume of the bun cache on a host whose grant says `volumes`. */
export const STEP_CACHE_VOLUME = 'factory-steps-bun'

/**
 * The line a step container's shell and the retention's ssh sessions open with (a run's ssh session syncs in its own EXIT
 * trap): a memory cgroup ends with each of them, and the kernel then moves every inode that cgroup dirtied and nobody wrote yet to the parent, in time that grows with their square. Every
 * container's exec on the host (each healthcheck) waits behind that move (issue 6921: load 172 on the VPS). Flushed
 * inodes move in linear time.
 */
export const FLUSH_ON_EXIT = 'trap sync EXIT'

/** The label of a warm box's container, its value the box's name: the server's reaper and retention find boxes by it. */
export const BOX_LABEL = 'factory.box'
/** The label of a box's checkout on the host, relative to the remote user's home. */
export const BOX_DIR_LABEL = 'factory.dir'

/** The label of a slot copy's `node_modules` volume, its value the copy as `<project>/<n>`: the retention reads it. */
export const STEP_COPY_LABEL = 'factory.copy'

/**
 * A path a step returns (project.yaml `steps.<name>.returns`): relative, no `.`, `..`, `.git` or `node_modules` part, and
 * only characters that are safe as they are in a shell line, a `find -path` and an rsync source.
 */
export const RETURN_PATH =
  /^(?!(?:.*\/)?(?:\.{1,2}|\.[Gg][Ii][Tt]|node_modules)(?:\/|$))[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/
/** A variable a step names (`steps.<name>.vars`). */
export const STEP_VAR = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Judged reds of one step on one host, all red on the mini too, before a red there is the answer (`redCounts`). */
export const TRUST_AGREEMENTS = 8

/** A name that looks like a secret's: such a variable never reaches a step host. */
export const SECRET_NAME = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL/i

/**
 * What a caller granted a slot off the mini needs to run its step there: the ssh target (an owner setting, never a
 * tracked file), the project's bare repository and the slot's worktree on that host, the image (the repo's Dockerfile or
 * the factory's with a bun), the git-ignored paths it carries, the memory ceiling of the container (`memoryCeilingMib`),
 * the cores it may count on, and whether the step itself reaches the network.
 */
export const RemoteGrant = z
  .object({
    target: z.string().min(1).max(200),
    /** the project's bare repository on the remote host, relative to the remote user's home */
    repo: z.string().min(1).max(500),
    /** the slot's worktree of it, relative to the remote user's home */
    dir: z.string().min(1).max(500),
    /** the bun of the factory's image; null: the repo's `packageManager` */
    bun: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .nullable(),
    /** the repo's own Dockerfile for the step, a repo-relative path; null: the factory's image */
    dockerfile: z.string().min(1).max(300).nullable(),
    carry: z.array(z.string().min(1).max(300)).max(32),
    /** the variables of the caller's environment the step gets, by name */
    vars: z.array(z.string().regex(STEP_VAR)).max(32).optional(),
    /** the worktree-relative files and directories copied back after the run */
    returns: z.array(z.string().max(300).regex(RETURN_PATH)).max(32).optional(),
    memoryMib: z.number().int().min(256),
    /** the idle cores of the host at the grant (at least 1): `FACTORY_STEP_CORES` in the step's environment */
    cores: z.number().int().min(1),
    /** `needs: [network]`: the step runs with the network; otherwise only its install does */
    network: z.boolean(),
    /** the docker platform the host builds and runs the step's image for; absent: the host's own */
    platform: z.enum(STEP_PLATFORMS).optional(),
    /** the docker endpoint on that host (its `DOCKER_HOST`); absent: the host's default */
    docker: z.string().min(1).max(300).optional(),
    /** the directory of the host's bare repositories, slot copies and caches, relative to the remote user's home; absent: `factory-steps` */
    root: z.string().min(1).max(100).optional(),
    /**
     * The step directory is mounted into the docker VM from the machine around it (the MacBook): each copy's `node_modules`
     * and the bun cache are docker volumes on the VM's own disk, so an install writes no file of that machine.
     */
    volumes: z.boolean().optional(),
    /**
     * A step its project calls `native`: it runs on the MacBook's macOS itself, in a sandbox, under `root`, in no
     * container. Granted only to a call that says `native`.
     */
    native: z.boolean().optional(),
    /** the project is admitted to a warm box by FACTORY_STEP_BOX_PROJECTS (named, or by `*`): the step runs in the worktree's warm box, else the old way */
    box: z.boolean().optional(),
    /**
     * The project did not declare the step remote (and the call is not pinned to the host): a host returns an exit code and no
     * file, so a run that wrote files there is run again on the mini, which holds the step (`StepDisagreement.wrote`).
     */
    learned: z.boolean().optional(),
    /**
     * The last judged reds of this step on this host were all red on the mini too: a red there is the answer and is not
     * run again (`kernel/remote-bench.ts` `redTrusted`); a red that looks like the host's own still is.
     */
    redCounts: z.boolean().optional(),
  })
  .meta({ id: 'RemoteGrant' })
export type RemoteGrant = z.infer<typeof RemoteGrant>

/**
 * The call the command makes when the whole of it is `make <target>`, with variable assignments at most: the target and
 * the assigned names. Absent for any other command.
 */
export const MakeCall = z.object({
  target: z.string().min(1).max(200),
  vars: z.array(z.string().min(1).max(200)).max(50),
})
export type MakeCall = z.infer<typeof MakeCall>

export const SlotBody = z
  .object({
    name: z.string().min(1).max(200),
    /** a `make <target>` call: under a typed label it runs as the declared step of that target (`declaredMakeStep`) */
    make: MakeCall.optional(),
    cwd: z.string().min(1).max(4096).optional(),
    limitMs: z
      .number()
      .int()
      .min(1)
      .max(24 * 3_600_000)
      .optional(),
    /** the resident size of the command's process tree now, and its peak so far */
    rssMib: z.number().int().min(0).optional(),
    peakRssMib: z.number().int().min(0).optional(),
    /** a renewal of a command that runs under a slot: if the lease lapsed meanwhile, the slot is taken back, not queued for */
    holding: z.boolean().optional(),
    /** the caller can run its step off the mini (a CLI that knows `RemoteGrant`); absent: the mini only */
    remote: z.boolean().optional(),
    /**
     * the caller can run a native grant (`RemoteGrant.native`); false: its tree's own `project.yaml` declares no native
     * step (`declaresNative`); absent: an older CLI. Neither gets one
     */
    native: z.boolean().optional(),
    /**
     * Why a mini grant is no move off it: without `remote`, why the caller keeps the step there (a path outside the
     * worktree, its own setting); with `confirms`, the red the mini would confirm
     */
    stays: z.string().max(300).optional(),
    /**
     * The step was red on a step host and another host may confirm it: one that takes it now is granted, whether or not it
     * would end the run sooner than the mini
     */
    confirms: z.boolean().optional(),
    /** the branch HEAD of `cwd` is on, which a hold for one branch is judged by; absent: detached, or an older CLI */
    branch: z.string().min(1).max(255).optional(),
    /** the command installs packages: it leaves the mini only for a warm box; absent: it installs none, or an older CLI */
    installs: z.boolean().optional(),
    /** the command calls a tool by its path on this host (make's `$(MAKE)`): only a step declared `remote: true` leaves */
    hostTool: z.boolean().optional(),
    /** the command runs a browser test: it leaves the mini only for a step that names its own image; absent: it runs none, or an older CLI */
    browser: z.boolean().optional(),
    /**
     * The bun of the caller's repo (`packageManager` of its package.json), which the server cannot see: the bun of a step
     * that names none. null: the repo names none, so such a step stays on the mini; absent: an older CLI, which decides itself.
     */
    repoBun: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .nullable()
      .optional(),
    /**
     * `slot run --off-mini`: the step runs on a step host or not at all. It waits out of the mini's line, and where no host
     * would ever take it the answer says `never`.
     */
    offMini: z.boolean().optional(),
    /** `FACTORY_SLOT_HOST`: the one host this step may run on, whatever the placement prefers */
    pin: StepHost.optional(),
    /** hosts that failed this caller (unreachable, the sync or the container failed): it is not placed there again */
    notOn: z.array(StepHost).max(MAX_FAILED_HOSTS).optional(),
    /**
     * With `holding`: the command runs on this host in this slot. A lease that lapsed and whose row is gone is taken back
     * there, never on the mini, where the step does not run.
     */
    runningOn: z.object({ host: StepHost, slot: z.number().int().min(1) }).optional(),
    /** the caller runs inside its landing's merge window (`FACTORY_LANDING=window`); the server checks who holds it */
    landing: z.literal('window').optional(),
    /**
     * A lead on another machine can send this command off its host through its request relay: a declared `remote: true`
     * step, typed as its `make` call
     */
    relay: z.boolean().optional(),
    /**
     * The id of the slot run whose command made this call: that holder takes no place while this call waits or runs, and
     * takes it again when the call ends. Ignored for a lead on another machine.
     */
    under: z.string().min(1).max(200).optional(),
  })
  .meta({ id: 'SlotBody' })

export const Slot = z
  .object({
    id: z.string(),
    name: z.string(),
    granted: z.boolean(),
    slot: z.number().int().nullable(),
    /** a holder that does not call again within this long loses the slot */
    leaseMs: z.number().int(),
    /** callers in line before this one */
    ahead: z.number().int(),
    /** how long the command may run once granted */
    runMs: z.number().int(),
    /** why the caller waits, when it does */
    why: z.string().nullable().default(null),
    /** what kind of wait `why` words: the same while only its figures move, so a caller says it once; an older server sends none */
    kind: z.string().optional(),
    /** where the granted step runs; an older server grants on the mini only */
    host: StepHost.default('mini'),
    /** set when `host` is not the mini: how to run the step there */
    remote: RemoteGrant.nullable().default(null),
    /** a granted step that may run in this many parts at once (`steps.<name>.split`) */
    split: z.number().int().min(2).max(8).optional(),
    /** an `offMini` call that no step host would take: nothing is waited for */
    never: z.boolean().optional(),
    /** nothing is held here: the caller runs its step off its host through the relay (answers `SlotBody.relay`) */
    relay: z.boolean().optional(),
  })
  .meta({ id: 'Slot' })
export type Slot = z.infer<typeof Slot>

export const SlotRelease = z.object({ released: z.boolean() }).meta({ id: 'SlotRelease' })

/** The most test results one step posts; a run past it keeps the first ones (`factory slot run` cuts the list). */
export const MAX_TEST_RESULTS = 50_000

/**
 * One test result of a step: a `<testcase>` of a JUnit file. Named after the OTel test attributes (`test.suite.name`,
 * `test.case.name`, `test.case.result.status`); `skip` and `flaky` are custom status values, which the convention allows.
 * `flaky`: it passed after a failed attempt of the same run. A test is identified by file, suite and name.
 */
export const TestResult = z
  .object({
    suite: z.string().max(500),
    name: z.string().min(1).max(1000),
    status: z.enum(['pass', 'fail', 'skip', 'flaky']),
    durationMs: z.number().int().min(0),
    /** the test's file, or what the runner names in its place; absent: it names none */
    file: z.string().max(500).optional(),
    /** how often the run executed it, retries included; absent: once */
    attempts: z.number().int().min(1).optional(),
  })
  .meta({ id: 'TestResult' })
export type TestResult = z.infer<typeof TestResult>

/**
 * The revision of the factory's own step image (`apps/cli/src/remote-step.ts` `stepDockerfile`). Bumped when the image
 * changes without its bun: it is part of the tag, so a host that holds the old image builds the new one once instead of
 * keeping it, and a red recorded on an older revision holds its step off no host any more (`kernel/remote-bench.ts`).
 * 2: PostgreSQL server binaries and jq (the shell tests of the unit step read JSON with it). 3: shellcheck
 * (software-factory's `check-fast` step runs it). 4: shellcheck at `SHELLCHECK`'s version, not Ubuntu 24.04's.
 * 5: Node at `NODE`'s version (and the libatomic it links). 6: built for arm64 too, so the MacBook runs it natively.
 * 7: rsync (the unit step tests the copy back of a step's `returns`). 8: zip (a browser target's `make extension` zips its bundle).
 * 9: PostgreSQL 18 from PostgreSQL's apt repository, as CI and the mini run (Ubuntu 24.04 ships 16 only).
 */
export const STEP_IMAGE_REVISION = 9

/**
 * What a red run off the mini failed on: its failing tests (with the run's duration and the timeout its output names), else
 * the last lines of its output and the test files that output reports a failure under.
 */
export const StepDisagreement = z
  .object({
    tests: z
      .array(
        z.object({
          name: z.string().min(1).max(1000),
          durationMs: z.number().int().min(0),
          timeoutMs: z.number().int().min(0).nullable(),
        }),
      )
      .max(200),
    tail: z.string().max(8000).nullable(),
    files: z.array(z.string().min(1).max(600)).max(5).optional(),
    /** the first kept output line that says an error: what a host lacked when the step ended early there */
    firstError: z.string().min(1).max(1000).optional(),
    /** the `STEP_IMAGE_REVISION` the red ran on; absent: a repo's own Dockerfile, a run that only wrote files, an older CLI */
    imageRevision: z.number().int().min(1).optional(),
    /** a green run off the mini that wrote these files, which a step host does not return: not a red, the step is held on the mini */
    wrote: z.array(z.string().min(1).max(600)).max(20).optional(),
    /** the line of a red learned step that looked up a name in a container with no network: the step is held on the mini */
    offline: z.string().min(1).max(600).optional(),
  })
  .meta({ id: 'StepDisagreement' })
export type StepDisagreement = z.infer<typeof StepDisagreement>

/**
 * Where the time of a step run off the mini went, in milliseconds: the snapshot, the host made ready (image, bare
 * repository), the push (all three on the caller), then on the host the checkout of the slot's copy, the install and the
 * step's container (both with their container's start), and the results read back and copied into the worktree. `copy`: whether the slot's copy was
 * made anew, cleared for another platform or kept.
 */
export const StepPhases = z.object({
  snapshotMs: z.number().int().min(0).optional(),
  prepareMs: z.number().int().min(0).optional(),
  pushMs: z.number().int().min(0).optional(),
  checkoutMs: z.number().int().min(0).optional(),
  /** only on a host with `volumes`: the volumes made and given to the container's user */
  volumesMs: z.number().int().min(0).optional(),
  installMs: z.number().int().min(0).optional(),
  stepMs: z.number().int().min(0).optional(),
  resultsMs: z.number().int().min(0).optional(),
  copy: z.enum(['new', 'platform', 'kept']).optional(),
  /** a run in a warm box: from the call to a box holding the worktree, and of that, the changes sent */
  boxOpenMs: z.number().int().min(0).optional(),
  boxSendMs: z.number().int().min(0).optional(),
  /** how the box was had; `reused` is a warm one */
  box: z.enum(['started', 'reused', 'reinstalled']).optional(),
})
export type StepPhases = z.infer<typeof StepPhases>

/** The wire between a box's agent and its client (`apps/cli/src/box/`): a change either side cannot read raises it. */
export const BOX_PROTOCOL = 2

/** A path in a box's worktree: relative, with no empty, `.`, `..` or `.git` part. */
export const BoxPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) => !path.includes('\0') && path.split('/').every((part) => !/^(?:|\.{1,2}|\.git)$/i.test(part)),
    'not a relative path inside the worktree',
  )

/** A file's mode as git writes it: plain, executable, link. */
export const BoxMode = z.enum(['100644', '100755', '120000'])
export type BoxMode = z.infer<typeof BoxMode>

/** A git object name: a tree, or a file's content (its blob). */
const GitObject = z.string().regex(/^[0-9a-f]{40,64}$/)

/** A run's id, made by the caller: it names a directory in the box, and a second run with it starts nothing. */
const BoxRunId = z.string().regex(/^[A-Za-z0-9-]{1,100}$/)

/** One file a command left different: what it was before, null where there was none. */
export const BoxFile = z.object({
  path: BoxPath,
  change: z.enum(['new', 'changed', 'removed']),
  /** git ignores it: `.gitignore` names it and the tree does not hold it */
  ignored: z.boolean(),
  /** `sha` is the content's git blob name, so it compares with `git hash-object` and `git ls-tree` */
  before: z.object({ mode: BoxMode, sha: GitObject }).nullable(),
})
export type BoxFile = z.infer<typeof BoxFile>

/**
 * How a run ended. `passed`: exit 0. `failed`: the command's own red, its time limit included. `infra`: the box's fault
 * (the command could not start, the memory ceiling, a full disk), which says nothing of the step. `lost`: there is no
 * result (cancelled, or the agent went away under it).
 */
export const BoxEnd = z.object({
  end: z.enum(['passed', 'failed', 'infra', 'lost']),
  /** why it did not end by itself; null: it did */
  reason: z.enum(['limit', 'cancelled', 'not_started', 'memory', 'disk', 'agent_gone']).nullable(),
  /** the error in words, where there is one */
  message: z.string().nullable(),
  /** as a shell gives it: 128 and the signal for a command a signal ended; null: it never ran, or nobody saw it end */
  exitCode: z.number().int().nullable(),
  cpuSeconds: z.number().min(0).nullable(),
  peakRssMib: z.number().int().min(0).nullable(),
  /** the bytes of output kept, stdout and stderr together: offsets run from 0 to this */
  outputBytes: z.number().int().min(0),
  /** more was written than is kept: the rest is gone */
  outputCut: z.boolean(),
  /**
   * the files the command changed or removed, bar `node_modules` and `.git`. null: not known (the reason is in
   * `message`), never "none", and the box takes no further tree
   */
  files: z.array(BoxFile).nullable(),
})
export type BoxEnd = z.infer<typeof BoxEnd>

/** What a client asks of a box's agent. `seq` is the client's number for the call; every answer to it carries it. */
export const BoxCall = z.discriminatedUnion('call', [
  /**
   * The worktree becomes `tree`: `files` (their bytes follow in the frame, one after the other) are written and `deleted`
   * removed. `base` is the tree the changes start from, the one the box holds; every file a run changed since then that
   * git does not ignore is named too, or the box would keep what the run wrote.
   */
  z.object({
    call: z.literal('apply'),
    seq: z.number().int(),
    base: GitObject,
    tree: GitObject,
    files: z.array(z.object({ path: BoxPath, mode: BoxMode, size: z.number().int().min(0) })),
    deleted: z.array(BoxPath),
  }),
  /** Starts the command, or attaches at 0 to the run that has this id. */
  z.object({
    call: z.literal('run'),
    seq: z.number().int(),
    id: BoxRunId,
    command: z.array(z.string()).min(1),
    /** the directory it runs in, below the worktree; absent: the worktree */
    cwd: BoxPath.optional(),
    /** added to the box's own environment */
    env: z.record(z.string(), z.string()),
    limitMs: z.number().int().min(1).max(2_147_483_647),
  }),
  /** The output from `offset` on, then the end. */
  z.object({
    call: z.literal('attach'),
    seq: z.number().int(),
    id: BoxRunId,
    offset: z.number().int().min(0),
  }),
  /** Ends the run's processes; answered by its end, once none is left. */
  z.object({ call: z.literal('cancel'), seq: z.number().int(), id: BoxRunId }),
  z.object({ call: z.literal('status'), seq: z.number().int() }),
  /** The client is still there: an agent ends a run nobody has asked about for a while. */
  z.object({ call: z.literal('beat'), seq: z.number().int(), id: BoxRunId }),
])
export type BoxCall = z.infer<typeof BoxCall>

export const BoxStatus = z.object({
  protocol: z.number().int(),
  /** the tree the worktree was last brought to; null: not known, the box needs a fresh checkout */
  tree: GitObject.nullable(),
  /** what runs changed since then and is still there */
  changed: z.array(BoxFile),
  /** the run going on */
  run: z.object({ id: BoxRunId, outputBytes: z.number().int().min(0) }).nullable(),
})
export type BoxStatus = z.infer<typeof BoxStatus>

export const BoxRefusal = z.enum([
  /** another run, or an apply, is going on */
  'busy',
  /** `base` is not the tree the box holds */
  'wrong_base',
  /** a file a run changed is not named: nothing was written */
  'uncovered',
  /** after the write the worktree is not `tree`: the box holds no known tree any more */
  'wrong_tree',
  'unknown_run',
  'bad_call',
])
export type BoxRefusal = z.infer<typeof BoxRefusal>

/** What a box's agent answers. */
export const BoxAnswer = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('applied'), seq: z.number().int(), tree: GitObject }),
  /** a piece of a run's output; its bytes follow in the frame */
  z.object({
    answer: z.literal('output'),
    seq: z.number().int(),
    offset: z.number().int().min(0),
    stream: z.enum(['stdout', 'stderr']),
  }),
  z.object({ answer: z.literal('ended'), seq: z.number().int(), end: BoxEnd }),
  z.object({ answer: z.literal('status'), seq: z.number().int(), status: BoxStatus }),
  z.object({ answer: z.literal('beat'), seq: z.number().int() }),
  z.object({ answer: z.literal('refused'), seq: z.number().int(), code: BoxRefusal, message: z.string() }),
])
export type BoxAnswer = z.infer<typeof BoxAnswer>

/**
 * What a run on a step host says of the host, cost or not: `POST /slots/:id/start`. Whether it got as far as its step's
 * command (no: the host's failure (ssh, docker, the image, the install), with its last error in one line) and whether it
 * found the host's disk full.
 */
export const StepStart = z
  .object({
    host: StepHost,
    cwd: z.string().min(1).max(4096),
    /** absent: the run ended with no word on it, and only `diskFull` is said */
    started: z.boolean().optional(),
    /** the run found the host's disk full: the server trims it */
    diskFull: z.boolean().optional(),
    /** how long ago the command started: a start says nothing of the runs that failed after that */
    agoMs: z.number().int().min(0).default(0),
    error: z.string().min(1).max(500).optional(),
  })
  .meta({ id: 'StepStart' })
export type StepStart = z.infer<typeof StepStart>

/** A call's command and environment, hashed by the CLI. */
const CommandKey = z.string().regex(/^[0-9a-f]{64}$/)

/**
 * What a finished step cost: `POST /slots/:id/cost`, appended to the ledger the grant rule learns from. The JUnit results
 * the step wrote ride along (`tests`), with the commit they ran on (`vcs.ref.head.revision`) and whether the tree had
 * uncommitted changes: a flake is the same code with both results, so only a clean tree counts for one.
 */
export const StepCost = z
  .object({
    name: z.string().min(1).max(200),
    /** as on `SlotBody`: the run is stored under the declared step it was placed as */
    make: MakeCall.optional(),
    cwd: z.string().min(1).max(4096).optional(),
    peakRssMib: z.number().int().min(0).nullable(),
    cpuSeconds: z.number().min(0).nullable(),
    durationMs: z.number().int().min(0),
    waitMs: z.number().int().min(0),
    exitCode: z.number().int().nullable(),
    /**
     * the caller's signal ended the run before its command did: `exitCode` is null, the run is no failed one, and its
     * minutes are counted as stopped ones
     */
    stopped: z.boolean().optional(),
    commit: z.string().min(1).max(64).optional(),
    dirty: z.boolean().optional(),
    /** the branch HEAD was on (absent: detached, or an older CLI) */
    branch: z.string().min(1).max(255).optional(),
    tests: z.array(TestResult).max(MAX_TEST_RESULTS).optional(),
    /** a part of a step run in parts: the one id every part of that call carries */
    call: z.string().min(1).max(100).optional(),
    /** where the step ran; absent: the mini (an older CLI) */
    host: StepHost.optional(),
    /** a `--quick` run: it asked for no slot, so the server writes its placement row from this cost */
    quick: z.boolean().optional(),
    /** off the mini: the git tree the step ran on (the snapshot of the worktree, carried paths included) */
    tree: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .optional(),
    /** off the mini: the red was the answer by the grant's `redCounts`, and no run on the mini followed */
    redTrusted: z.boolean().optional(),
    /**
     * a run on the mini that judged a red off the mini. true: green here, the step was red on a step host. false: red
     * here too (the record `redCounts` is read from)
     */
    disagreed: z.boolean().optional(),
    /** with `disagreed` (true or false): the step host it was red on; absent (an older CLI): `vps` */
    disagreedWith: StepHost.optional(),
    /** with `disagreed`: what the red run off the mini failed on */
    disagreement: StepDisagreement.optional(),
    /** a run on the mini after the command could not start off it (a placement fault): no disagreement, no bench */
    placementFault: z.boolean().optional(),
    /** off the mini: where the run's time went */
    phases: StepPhases.optional(),
    /**
     * which command ran (arguments and environment, hashed), with `tree`: what a later call of the same command on the same
     * tree is answered by. Absent: this run answers nobody (a green one that changed the tree, a step that always runs).
     */
    commandKey: CommandKey.optional(),
  })
  .meta({ id: 'StepCost' })
export type StepCost = z.infer<typeof StepCost>

/** `POST /slots/green`: is the call already answered by an earlier run (green or red), asked before any slot. */
export const GreenStepBody = z
  .object({
    name: z.string().min(1).max(200),
    make: MakeCall.optional(),
    cwd: z.string().min(1).max(1000),
    tree: z.string().regex(/^[0-9a-f]{40,64}$/),
    commandKey: CommandKey,
  })
  .meta({ id: 'GreenStepBody' })
export type GreenStepBody = z.infer<typeof GreenStepBody>

/** The run that answers the call; both null: it runs. `returns`: a green step's files, which must still be there. */
export const GreenStep = z
  .object({
    green: z
      .object({
        run: z.number().int().positive(),
        at: z.iso.datetime(),
        host: StepHost.nullable(),
        returns: z.array(z.string()),
      })
      .nullable(),
    /**
     * the newest run was red on the same tree and command, with failed tests stored: its exit code is the answer.
     * Absent from a server that does not say.
     */
    red: z
      .object({
        run: z.number().int().positive(),
        at: z.iso.datetime(),
        host: StepHost.nullable(),
        exitCode: z.number().int().min(1).max(255),
        failures: z.number().int().positive(),
        /** the first of them */
        failed: z.array(z.object({ suite: z.string(), name: z.string(), file: z.string().optional() })),
      })
      .nullable()
      .optional(),
  })
  .meta({ id: 'GreenStep' })
export type GreenStep = z.infer<typeof GreenStep>

/** `POST /slots/answered`: the call was answered by run `run`, green or red, and nothing ran. */
export const StepAnswerBody = z.object({ run: z.number().int().positive() }).meta({ id: 'StepAnswerBody' })

/**
 * One finished `factory merge-lock` call: `POST /merge-windows`. `requestedAt` is when it asked for the project's merge
 * window, `acquiredAt` when it got it (absent when it never did), `releasedAt` when it gave the window back or gave up.
 * `cwd` is the directory the call ran in: the lead whose worktree holds it waited. What refused the window is optional
 * (absent or null: not reported): `step` is the step that refused (null when none did), `head` the sha the window was for,
 * `allowRed` and `noCi` how the call was made, `enteredGreen` whether that head had green CI when it entered,
 * `ci` why it merged without CI on that head: the repo's `merge-disjoint` rule, its tree proven on top of the land ahead, or by the run of its batch's top.
 */
export const MergeWindow = z
  .object({
    project: z.string().min(1).max(200),
    cwd: z.string().min(1).max(4096).optional(),
    requestedAt: z.iso.datetime(),
    acquiredAt: z.iso.datetime().nullable(),
    releasedAt: z.iso.datetime(),
    exitCode: z.number().int().nullable(),
    step: z.string().min(1).max(200).nullish(),
    head: z.string().min(1).max(64).nullish(),
    allowRed: z.boolean().nullish(),
    noCi: z.boolean().nullish(),
    enteredGreen: z.boolean().nullish(),
    ci: z.enum(['skipped-disjoint', 'proven-tree', 'batch-tree', 'step-hosts']).nullish(),
  })
  .meta({ id: 'MergeWindow' })
