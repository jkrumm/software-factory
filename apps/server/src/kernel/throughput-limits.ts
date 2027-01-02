/** The figures the throughput loop's reads and rules share (`domains/improve/throughput.ts`, `read/throughput-loop.ts`). */

import { OWNER_PLAN_KINDS } from '@software-factory/contract'

/** The days before a ranking window a project's slot-minutes per closed Issue are compared with. */
export const BASELINE_DAYS = 14
/** How a step's name ends when it is a whole fast check in one slot (`<project> check-fast`): what `budgets.fast` measures. */
export const CHECK_FAST_SUFFIX = ' check-fast'
/** A step whose 90th percentile peak is over this many MiB is over budget when the project sets none. */
export const DEFAULT_PEAK_MIB = 2048
/** A process that grew by this much between its first and last notable minute grew without bound. */
export const PROCESS_GROWTH_MIB = 1024
/**
 * Programs whose footprint is mostly shared memory they map, so it rises to a fixed bound and stays: a database server's
 * processes each count the `shared_buffers` pages they touched (2 GiB on the mini: the io workers, checkpointer and writer
 * of one cluster read 1.7 to 2.1 GiB, 2026-11-14). Growth of such a process is not a leak, and the growth rule does not read it;
 * the class rows count a cluster's mapping once (`classRows`).
 */
const SHARED_MEMORY_PROGRAMS: ReadonlySet<string> = new Set(['postgres'])
/** Whether a process name is one of those programs; a child that sets its process title (`postgres: io worker 0`) is named `postgres:`. */
export const isSharedMemoryProgram = (name: string): boolean => SHARED_MEMORY_PROGRAMS.has(name.replace(/:$/, ''))
/**
 * The macOS kernel's own process (pid 0). Its footprint is the kernel's wired and compressed memory, which rises and
 * falls with the host's memory pressure (2.8 to 8.8 GiB within 46 minutes, 2026-11-16): a symptom, not a leak, and nothing
 * a lead can shrink. `swap_growth` and the pressure level read the pressure itself; the growth rule does not read this process.
 */
export const isKernelTask = (name: string): boolean => name === 'kernel_task'
/**
 * Apple's malware scanners (`XProtectRemediatorPirrit <uuid>` and its siblings). A scan reads the disk into memory (491 MiB
 * to 6.3 GiB within 33 minutes, 2026-11-18, back at 27 MiB after) and the process ends or shrinks by itself: a transient peak
 * of the OS, nothing a lead can shrink. The growth rule does not read it.
 */
export const isTransientScanner = (name: string): boolean => name.startsWith('XProtectRemediator')
/**
 * Compiler processes. One grows from near zero to the size of what it compiles and exits, so its max minus min is no leak,
 * and every compile of a large crate would qualify again (a rustc of one crate read 1.7 GiB, 2027-01-02). The growth rule does
 * not read them; `step_peak_mib` judges the memory of the step that compiles.
 */
const COMPILERS: ReadonlySet<string> = new Set(['rustc', 'swift-frontend', 'clang', 'cc1', 'cc1plus'])
export const isCompiler = (name: string): boolean => COMPILERS.has(name)
/**
 * macOS's file-events daemon. It grows without bound on the dev host (61 GiB on 2026-11-06; 3430 MB on 2026-11-30), and no
 * repo's lead can shrink it: dotfiles' hourly job `com.jkrumm.fseventsd-watch` (scripts/fseventsd-watch.sh) restarts it above
 * 1.5 GiB, which is the remedy. The growth rule does not read it, unconditionally: the job is the guard (its jobrun record is graded),
 * and the host's heartbeat warns on the leak if the job stops.
 */
export const isFileEventsDaemon = (name: string): boolean => name === 'fseventsd'
/** The runs of a day a budget is judged on: fewer than this many is too few to say. */
export const MIN_FAST_RUNS = 3
/** A quick check's run time is judged from this many of its runs: a quick budget is a tighter claim than a fast one. */
export const MIN_QUICK_RUNS = 5
export const MIN_FAIL_RUNS = 5
/** The project the queue's wait is filed on (the queue is the factory's), and a process of no repo. */
export const QUEUE_PROJECT = 'software-factory'

/**
 * The tenant class's budget: what the dotfiles program aims at with its work profile up. 7680 MiB is the 6144 MiB budget
 * raised by the 1.5 GiB the Colima VM's ceiling rose (3.5 to 5 GiB, dotfiles 8731, 2026-12-20): the VM keeps the same 2.5 GiB
 * of launchd headroom it had. Revert: set it back to 6144.
 */
export const DEFAULT_TENANT_BUDGET_MIB = 7680
/** The repo that owns the host's configuration, where a tenant finding is filed. */
export const DEFAULT_TENANT_PROJECT = 'dotfiles'
/** A tenant whose 24 h average footprint is this far above its own median of the 14 days before has grown. */
export const TENANT_GROWTH_MIB = 1024
/**
 * Whether a tenant is a VM (`vm:<instance>`, `domains/capacity/classes.ts`). A vz guest never returns memory while it runs
 * (dotfiles `docs/devhost-health.md`), so the host footprint of a VM climbs to its configured ceiling: a rise of a VM that
 * already ran is that ceiling being used, or a deliberate raise of it, and the growth rule does not read it. The class
 * budget still counts every VM.
 */
export const isVmTenant = (tenant: string): boolean => tenant.startsWith('vm:')
/** The hours the regression rule averages a tenant over, and the buckets of that length its median is taken from. */
export const TENANT_DAY_HOURS = 24
/** A tenant's median is read only from this many buckets of sampled hours: fewer is too short a past to call growth. */
export const MIN_TENANT_BASELINE_DAYS = 7
/** The memory one test slot holds (the default step budget): the excess of a tenant is turned into slot-minutes by it. */
export const SLOT_MEMORY_MIB = DEFAULT_PEAK_MIB

/**
 * The queue waits the throughput loop ranks, by the interval kinds each counts (`domains/capacity/waits.ts`): the minutes
 * Issues waited for host memory (stored intervals of the retired memory fit, `memory_fit`, count here too), for an account (its
 * window closed; stored intervals of the retired account cap count here too), for a repo's claim, for a lane's cap (those two are read but never ranked: the caps are
 * the owner's settings). A wait behind an `after` edge, a stopped line, a
 * Spec at the owner, a date, a drain, the boot grace, the load or the lead aim is no cost a lead can cut and is left out.
 */
export const WAIT_SUBJECTS = {
  memory: ['memory', 'memory_fit'],
  account: ['window', 'cap'],
  claim: ['claim'],
  lane: ['lane'],
} as const
export type WaitSubject = keyof typeof WAIT_SUBJECTS
export const waitSubjectOf = (kind: string): WaitSubject | null =>
  (Object.keys(WAIT_SUBJECTS) as WaitSubject[]).find((s) => (WAIT_SUBJECTS[s] as readonly string[]).includes(kind)) ??
  null

/** The interval kinds that are no cost of the factory: an `after` edge, a line stopped by an incident, a Spec at the owner, a date. */
export const OWNED_ELSEWHERE_KINDS = [
  'chain',
  'line',
  'finalizing',
  'spec',
  'date',
  'gate',
  ...OWNER_PLAN_KINDS,
  'unknown_project',
] as const
